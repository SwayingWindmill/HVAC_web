import { readFile, readdir } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

export interface BoundaryViolation {
  code: string;
  file: string;
  import: string | null;
  message: string;
}

export interface BoundaryInspectionResult {
  valid: boolean;
  modules: string[];
  sourceFiles: number;
  errors: BoundaryViolation[];
}

export interface InspectOptions {
  requireCompleteModuleSet?: boolean;
  requirePackageExports?: boolean;
}

export const OPERATIONS_AGENT_SERVICE_PACKAGE_NAME = '@hvac/operations-agent-service';

export const OPERATIONS_AGENT_SERVICE_MODULES = Object.freeze([
  'agent',
  'application',
  'runtime-pi',
  'tools',
  'persistence',
  'transport-http',
  'bootstrap',
]);

const adapterModules = OPERATIONS_AGENT_SERVICE_MODULES.filter((name) => (
  !['agent', 'application', 'bootstrap'].includes(name)
));

const allowedInternalDependencies: Readonly<Record<string, readonly string[]>> = Object.freeze({
  root: ['agent', 'application', 'bootstrap'],
  agent: [],
  application: ['agent'],
  bootstrap: OPERATIONS_AGENT_SERVICE_MODULES.filter((name) => name !== 'bootstrap'),
  ...Object.fromEntries(adapterModules.map((name) => [name, ['application']])),
  tools: ['agent', 'application'],
  'runtime-pi': ['agent'],
});

const externalImportForbiddenModules = new Set(['agent', 'application']);
const forbiddenToolBypassPatterns = Object.freeze([
  { name: 'ClickHouse', pattern: /clickhouse/iu },
  { name: 'Cube', pattern: /\bcube(?:js)?\b/iu },
  { name: 'ThingsBoard', pattern: /thingsboard/iu },
  { name: 'Command API', pattern: /\/(?:api|internal)\/v\d+\/commands?(?:\/|['"`])/iu },
  { name: 'Command Intent API', pattern: /\/(?:api|internal)\/v\d+\/command-intents?(?:\/|['"`])/iu },
]);
const toPortablePath = (value: string): string => value.split(sep).join('/');
const removeSourceExtension = (value: string): string => value.replace(/\.(?:[cm]?ts|[cm]?js)$/u, '');

const listTypeScriptFiles = async (directory: string): Promise<string[]> => {
  const files: string[] = [];
  let entries: Dirent[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (cause) {
    if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT') return files;
    throw cause;
  }

  for (const entry of entries) {
    const absolutePath = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listTypeScriptFiles(absolutePath));
    } else if (entry.isFile() && /\.[cm]?ts$/u.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      files.push(absolutePath);
    }
  }
  return files.sort();
};

const moduleForFile = (srcRoot: string, absolutePath: string): string | null => {
  const relPath = toPortablePath(relative(srcRoot, absolutePath));
  if (relPath === 'index.ts') return 'root';
  const [moduleName] = relPath.split('/');
  return OPERATIONS_AGENT_SERVICE_MODULES.includes(moduleName) ? moduleName : null;
};

const parseSourceFile = (sourceText: string, fileName: string): ts.SourceFile => (
  ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true)
);

const importSpecifiers = (sourceText: string, fileName: string): string[] => {
  const sourceFile = parseSourceFile(sourceText, fileName);
  const imports: string[] = [];

  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier
      && ts.isStringLiteralLike(node.moduleSpecifier)) {
      imports.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length === 1
      && ts.isStringLiteralLike(node.arguments[0])) {
      imports.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return imports;
};

const sourceStringLiterals = (sourceText: string, fileName: string): string[] => {
  const sourceFile = parseSourceFile(sourceText, fileName);
  const values: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      values.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return values;
};

const FORBIDDEN_MUTATING_METHODS = new Set(['PUT', 'PATCH', 'DELETE']);
const PERSISTENCE_TRANSACTION_FILE = 'persistence/internal/postgres-tenant-transaction.ts';

const unwrapTypeAssertions = (expression: ts.Expression): ts.Expression => {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current)
    || ts.isAsExpression(current)
    || ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
};

const inspectPersistenceCalls = (
  sourceText: string,
  relFile: string,
): BoundaryViolation[] => {
  if (relFile === PERSISTENCE_TRANSACTION_FILE) return [];
  const sourceFile = parseSourceFile(sourceText, relFile);
  const errors: BoundaryViolation[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const propName = node.expression.name.text;
      const targetText = node.expression.expression.getText(sourceFile);
      if (propName === 'connect') {
        errors.push({
          code: 'PERSISTENCE_DIRECT_CONNECT_FORBIDDEN',
          file: relFile,
          import: null,
          message: 'Persistence modules must acquire connections through withTenantTransaction() in postgres-tenant-transaction.ts.',
        });
      } else if (propName === 'query' && /pool$/i.test(targetText)) {
        const firstArg = node.arguments[0] ? unwrapTypeAssertions(node.arguments[0]) : null;
        const sqlText = firstArg && (ts.isStringLiteralLike(firstArg) || ts.isNoSubstitutionTemplateLiteral(firstArg))
          ? firstArg.text.trim()
          : '';
        const isAllowedPoolQuery = /^SELECT\s+1$/iu.test(sqlText)
          || sqlText === 'SELECT agent_operations.interrupt_orphaned_active_runs($1) AS interrupted_count';
        if (!isAllowedPoolQuery) {
          errors.push({
            code: 'PERSISTENCE_BYPASSES_TENANT_RLS',
            file: relFile,
            import: null,
            message: 'Persistence pool.query() outside SELECT 1 or interrupt_orphaned_active_runs bypasses withTenantTransaction() tenant RLS scoping.',
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return errors;
};

const inspectToolHttpMethods = (
  sourceText: string,
  relFile: string,
): BoundaryViolation[] => {
  const sourceFile = parseSourceFile(sourceText, relFile);
  const errors: BoundaryViolation[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node)) {
      const propName = ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name) ? node.name.text : '';
      if (propName === 'method') {
        const val = unwrapTypeAssertions(node.initializer);
        if ((ts.isStringLiteralLike(val) || ts.isNoSubstitutionTemplateLiteral(val))
          && FORBIDDEN_MUTATING_METHODS.has(val.text.trim().toUpperCase())) {
          errors.push({
            code: 'FORBIDDEN_MUTATING_HTTP_METHOD',
            file: relFile,
            import: null,
            message: `Operations Agent tools are strictly read-only and cannot declare HTTP method ${val.text}.`,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return errors;
};

const expectedModuleEntry = (srcRoot: string, moduleName: string): string => removeSourceExtension(
  resolve(srcRoot, moduleName, 'index.ts'),
);

const inspectImport = ({
  srcRoot,
  sourceFile,
  sourceModule,
  specifier,
}: {
  srcRoot: string;
  sourceFile: string;
  sourceModule: string;
  specifier: string;
}): BoundaryViolation[] => {
  if (specifier === OPERATIONS_AGENT_SERVICE_PACKAGE_NAME
    || specifier.startsWith(`${OPERATIONS_AGENT_SERVICE_PACKAGE_NAME}/`)) {
    return [{
      code: 'SELF_PACKAGE_IMPORT_FORBIDDEN',
      file: toPortablePath(relative(srcRoot, sourceFile)),
      import: specifier,
      message: 'Service modules must use relative imports through another module index.ts entry.',
    }];
  }
  if (!specifier.startsWith('.')) {
    return externalImportForbiddenModules.has(sourceModule)
      ? [{
        code: 'EXTERNAL_IMPORT_FORBIDDEN',
        file: toPortablePath(relative(srcRoot, sourceFile)),
        import: specifier,
        message: `${sourceModule} cannot import external package ${specifier}.`,
      }]
      : [];
  }

  const resolvedTarget = removeSourceExtension(resolve(dirname(sourceFile), specifier));
  const relativeTarget = toPortablePath(relative(srcRoot, resolvedTarget));
  if (relativeTarget === '..' || relativeTarget.startsWith('../')) {
    return [{
      code: 'RELATIVE_IMPORT_OUTSIDE_SOURCE',
      file: toPortablePath(relative(srcRoot, sourceFile)),
      import: specifier,
      message: 'Service source imports must remain inside the service src directory.',
    }];
  }

  const targetModule = relativeTarget === 'index' ? 'root' : relativeTarget.split('/')[0];
  if (!OPERATIONS_AGENT_SERVICE_MODULES.includes(targetModule)) return [];
  if (targetModule === sourceModule) return [];

  const errors: BoundaryViolation[] = [];
  if (!allowedInternalDependencies[sourceModule]?.includes(targetModule)) {
    errors.push({
      code: 'MODULE_DEPENDENCY_FORBIDDEN',
      file: toPortablePath(relative(srcRoot, sourceFile)),
      import: specifier,
      message: `${sourceModule} cannot depend on ${targetModule}.`,
    });
  }
  if (resolvedTarget !== expectedModuleEntry(srcRoot, targetModule)) {
    errors.push({
      code: 'CROSS_MODULE_INTERNAL_IMPORT',
      file: toPortablePath(relative(srcRoot, sourceFile)),
      import: specifier,
      message: `Cross-module imports must target ${targetModule}/index.ts.`,
    });
  }
  return errors;
};

const expectedExports: Readonly<Record<string, { types: string; import: string }>> = Object.freeze({
  '.': {
    types: './dist/index.d.ts',
    import: './dist/index.js',
  },
});

const inspectPackageExports = async (serviceRoot: string): Promise<BoundaryViolation[]> => {
  let packageJson: { exports?: Record<string, { types?: string; import?: string }> };
  try {
    packageJson = JSON.parse(await readFile(resolve(serviceRoot, 'package.json'), 'utf8')) as {
      exports?: Record<string, { types?: string; import?: string }>;
    };
  } catch (cause) {
    return [{
      code: 'PACKAGE_MANIFEST_INVALID',
      file: 'package.json',
      import: null,
      message: cause instanceof Error ? cause.message : String(cause),
    }];
  }

  const errors: BoundaryViolation[] = [];
  for (const [exportName, expected] of Object.entries(expectedExports)) {
    const actual = packageJson.exports?.[exportName];
    if (actual?.types !== expected.types || actual?.import !== expected.import) {
      errors.push({
        code: 'PACKAGE_EXPORT_MISSING',
        file: 'package.json',
        import: exportName,
        message: `${exportName} must export ${expected.types} and ${expected.import}.`,
      });
    }
  }
  for (const exportName of Object.keys(packageJson.exports ?? {})) {
    if (!(exportName in expectedExports)) {
      errors.push({
        code: 'PACKAGE_EXPORT_FORBIDDEN',
        file: 'package.json',
        import: exportName,
        message: 'Only the service root may be exported outside the modular monolith.',
      });
    }
  }
  return errors;
};

export const inspectOperationsAgentServiceBoundaries = async (
  serviceRoot: string,
  {
    requireCompleteModuleSet = true,
    requirePackageExports = true,
  }: InspectOptions = {},
): Promise<BoundaryInspectionResult> => {
  const absoluteRoot = resolve(serviceRoot);
  const srcRoot = resolve(absoluteRoot, 'src');
  const files = await listTypeScriptFiles(srcRoot);
  const errors: BoundaryViolation[] = [];
  const discoveredModules = new Set<string>();

  for (const sourceFile of files) {
    const sourceModule = moduleForFile(srcRoot, sourceFile);
    if (!sourceModule) {
      errors.push({
        code: 'SOURCE_OUTSIDE_MODULE',
        file: toPortablePath(relative(srcRoot, sourceFile)),
        import: null,
        message: 'Every source file must belong to the root entry or an accepted module.',
      });
      continue;
    }
    if (sourceModule !== 'root') discoveredModules.add(sourceModule);

    const sourceText = await readFile(sourceFile, 'utf8');
    const relFile = toPortablePath(relative(srcRoot, sourceFile));
    for (const specifier of importSpecifiers(sourceText, sourceFile)) {
      errors.push(...inspectImport({ srcRoot, sourceFile, sourceModule, specifier }));
    }
    if (sourceModule === 'persistence') {
      errors.push(...inspectPersistenceCalls(sourceText, relFile));
    }
    if (sourceModule === 'tools') {
      const literalValues = sourceStringLiterals(sourceText, sourceFile);
      for (const forbidden of forbiddenToolBypassPatterns) {
        if (literalValues.some((value) => forbidden.pattern.test(value))) {
          errors.push({
            code: 'FORBIDDEN_OWNER_BYPASS_PATH',
            file: relFile,
            import: null,
            message: `Operations Agent tools cannot contain a ${forbidden.name} access path.`,
          });
        }
      }
      errors.push(...inspectToolHttpMethods(sourceText, relFile));
    }
  }

  if (requireCompleteModuleSet) {
    for (const moduleName of OPERATIONS_AGENT_SERVICE_MODULES) {
      if (!files.some((file) => removeSourceExtension(file) === expectedModuleEntry(srcRoot, moduleName))) {
        errors.push({
          code: 'MODULE_ENTRY_MISSING',
          file: `${moduleName}/index.ts`,
          import: null,
          message: `Missing public entry for ${moduleName}.`,
        });
      }
    }
    if (!files.some((file) => removeSourceExtension(file) === removeSourceExtension(resolve(srcRoot, 'index.ts')))) {
      errors.push({
        code: 'ROOT_ENTRY_MISSING',
        file: 'index.ts',
        import: null,
        message: 'Missing service root public entry.',
      });
    }
  }

  if (requirePackageExports) errors.push(...await inspectPackageExports(absoluteRoot));

  return {
    valid: errors.length === 0,
    modules: OPERATIONS_AGENT_SERVICE_MODULES.filter((name) => discoveredModules.has(name)),
    sourceFiles: files.length,
    errors,
  };
};

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), '..');
const invokedPath = process.argv[1] ? resolve(process.argv[1]) : null;
if (invokedPath === scriptPath) {
  const serviceRoot = process.argv[2] ?? resolve(repositoryRoot, 'services/operations-agent-service');
  const result = await inspectOperationsAgentServiceBoundaries(serviceRoot);
  if (result.valid) {
    console.log(`Operations Agent service boundaries passed: ${result.modules.length} modules, ${result.sourceFiles} source files.`);
  } else {
    console.error('Operations Agent service boundaries failed.');
    for (const error of result.errors) {
      console.error(`- [${error.code}] ${error.file}${error.import ? ` -> ${error.import}` : ''}: ${error.message}`);
    }
    process.exitCode = 1;
  }
}
