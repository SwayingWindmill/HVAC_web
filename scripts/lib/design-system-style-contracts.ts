import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import ts from 'typescript';

export interface SealedComponentSpec {
  readonly name: string;
  readonly sourceFile: string;
  readonly moduleBase: string;
  readonly customError?: string;
}

export const SEALED_DESIGN_COMPONENTS: readonly SealedComponentSpec[] = [
  {
    name: 'FactTile',
    sourceFile: 'apps/hvac-web/src/blocks/fact-list/fact-list.tsx',
    moduleBase: 'apps/hvac-web/src/blocks/fact-list',
    customError: 'FactTile does not accept className; pass valueClassName for the <dd> value or wrap FactTile in <div className="col-span-..."> for grid layout',
  },
  {
    name: 'MetricValue',
    sourceFile: 'apps/hvac-web/src/blocks/metric-card/metric-card.tsx',
    moduleBase: 'apps/hvac-web/src/blocks/metric-card',
  },
  {
    name: 'PageHeader',
    sourceFile: 'apps/hvac-web/src/blocks/page-header/page-header.tsx',
    moduleBase: 'apps/hvac-web/src/blocks/page-header',
  },
  {
    name: 'PageMeta',
    sourceFile: 'apps/hvac-web/src/blocks/page-header/page-header.tsx',
    moduleBase: 'apps/hvac-web/src/blocks/page-header',
  },
  {
    name: 'PanelHeader',
    sourceFile: 'apps/hvac-web/src/blocks/panel/panel.tsx',
    moduleBase: 'apps/hvac-web/src/blocks/panel',
  },
  {
    name: 'PanelLink',
    sourceFile: 'apps/hvac-web/src/blocks/panel/panel.tsx',
    moduleBase: 'apps/hvac-web/src/blocks/panel',
  },
  {
    name: 'PanelCount',
    sourceFile: 'apps/hvac-web/src/blocks/panel/panel.tsx',
    moduleBase: 'apps/hvac-web/src/blocks/panel',
  },
  {
    name: 'StateCard',
    sourceFile: 'apps/hvac-web/src/blocks/state/state-card.tsx',
    moduleBase: 'apps/hvac-web/src/blocks/state',
  },
  {
    name: 'DataTableBlock',
    sourceFile: 'apps/hvac-web/src/blocks/data-table/data-table-block.tsx',
    moduleBase: 'apps/hvac-web/src/blocks/data-table',
  },
  {
    name: 'PageSkeleton',
    sourceFile: 'apps/hvac-web/src/components/hvac/page-skeleton.tsx',
    moduleBase: 'apps/hvac-web/src/components/hvac/page-skeleton',
  },
  {
    name: 'DataFreshness',
    sourceFile: 'apps/hvac-web/src/components/hvac/data-freshness.tsx',
    moduleBase: 'apps/hvac-web/src/components/hvac/data-freshness',
  },
  {
    name: 'RangeBar',
    sourceFile: 'apps/hvac-web/src/components/hvac/range-bar.tsx',
    moduleBase: 'apps/hvac-web/src/components/hvac/range-bar',
  },
  {
    name: 'StatusTracker',
    sourceFile: 'apps/hvac-web/src/components/hvac/status-tracker.tsx',
    moduleBase: 'apps/hvac-web/src/components/hvac/status-tracker',
  },
  {
    name: 'EquipmentTile',
    sourceFile: 'apps/hvac-web/src/components/hvac/equipment-symbol.tsx',
    moduleBase: 'apps/hvac-web/src/components/hvac/equipment-symbol',
  },
  {
    name: 'EquipmentSymbol',
    sourceFile: 'apps/hvac-web/src/components/hvac/equipment-symbol.tsx',
    moduleBase: 'apps/hvac-web/src/components/hvac/equipment-symbol',
  },
];

const SEALED_BY_NAME = new Map<string, SealedComponentSpec>(
  SEALED_DESIGN_COMPONENTS.map((spec) => [spec.name, spec]),
);

const SEALED_SOURCE_FILES = [...new Set(SEALED_DESIGN_COMPONENTS.map((spec) => spec.sourceFile))].sort();

const WEB_ARBITRARY_STYLE_BASELINE_PATH = 'scripts/web-arbitrary-style-baseline.json';

const RAW_PALETTE_UTILITY_RE = /^(?:text|bg|border|ring|fill|stroke|divide|outline|from|via|to)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}(?:\/(?:\d+|\[[^\]]+\]))?$/;

const HARDCODED_COLOR_ARBITRARY_RE = /^(?:text|bg|border|ring|fill|stroke|divide|outline)-\[(?:#|rgb\(|rgba\(|hsl\(|hsla\(|oklch\(|oklab\(|lab\(|lch\()[^\]]*\](?:\/(?:\d+|\[[^\]]+\]))?$/i;

const ARBITRARY_STYLE_TOKEN_RE = /^-?(?:text|leading|tracking|rounded(?:-[trblse]{1,2})?|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|gap-x|gap-y|space-x|space-y|bg|border|ring|shadow)-\[([^\]]+)\](?:\/(?:\d+|\[[^\]]+\]))?$/;

interface ArbitraryStyleBaseline {
  readonly schemaVersion: number;
  readonly policy: string;
  readonly maxTotal: number;
  readonly legacyFileCaps: Readonly<Record<string, number>>;
}

export interface ArbitraryStyleSample {
  readonly line: number;
  readonly token: string;
}

export interface ArbitraryStyleInventory {
  readonly total: number;
  readonly perFile: ReadonlyMap<string, number>;
  readonly samples: ReadonlyMap<string, readonly ArbitraryStyleSample[]>;
}

function repoRelative(root: string, filePath: string): string {
  return relative(root, filePath).replaceAll('\\', '/');
}

function lineOfNode(sourceFile: ts.SourceFile, node: ts.Node): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

async function collectTsSources(directory: string): Promise<string[]> {
  if (!existsSync(directory)) return [];
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectTsSources(fullPath));
    } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.gen.ts') && !entry.name.endsWith('.d.ts')) {
      files.push(fullPath);
    }
  }
  return files.sort();
}

function parseSourceFile(filePath: string, source: string): ts.SourceFile {
  return ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function isStyleLiteralNode(node: ts.Node): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateHead | ts.TemplateMiddle | ts.TemplateTail {
  if (!(ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node))) {
    return false;
  }
  const parent = node.parent;
  if (!parent) return true;
  if ((ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) && parent.moduleSpecifier === node) return false;
  if (ts.isExternalModuleReference(parent) && parent.expression === node) return false;
  if (ts.isLiteralTypeNode(parent)) return false;
  return true;
}

function isInsideTestIdAttribute(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isJsxAttribute(current) && ts.isIdentifier(current.name)) {
      return current.name.text === 'data-testid' || current.name.text === 'testId';
    }
    if (ts.isJsxOpeningLikeElement(current) || ts.isJsxElement(current)) return false;
    current = current.parent;
  }
  return false;
}

/** Splits off Tailwind variant prefixes (`hover:`, `data-[state=on]:`, `[&>svg]:`) outside brackets. */
export function extractBaseUtilityToken(token: string): string {
  let bracketDepth = 0;
  let lastVariantColon = -1;
  for (let i = 0; i < token.length; i += 1) {
    const ch = token[i];
    if (ch === '[') bracketDepth += 1;
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
    else if (ch === ':' && bracketDepth === 0) lastVariantColon = i;
  }
  return lastVariantColon === -1 ? token : token.slice(lastVariantColon + 1);
}

function forEachStyleToken(
  sourceFile: ts.SourceFile,
  onToken: (line: number, rawToken: string, baseToken: string) => void,
): void {
  const visit = (node: ts.Node): void => {
    if (isStyleLiteralNode(node) && !isInsideTestIdAttribute(node)) {
      const line = lineOfNode(sourceFile, node);
      for (const rawToken of node.text.trim().split(/\s+/)) {
        if (!rawToken) continue;
        onToken(line, rawToken, extractBaseUtilityToken(rawToken));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

function stripTsExtension(modulePath: string): string {
  return modulePath.replace(/\/index\.(?:ts|tsx)$/, '').replace(/\.(?:ts|tsx)$/, '');
}

function resolveImportModuleBase(root: string, srcRoot: string, fromFile: string, specifier: string): string | null {
  if (specifier.startsWith('@/')) {
    return stripTsExtension(repoRelative(root, resolve(srcRoot, specifier.slice(2))));
  }
  if (specifier.startsWith('.')) {
    return stripTsExtension(repoRelative(root, resolve(dirname(fromFile), specifier)));
  }
  return null;
}

function matchesSealedModule(resolvedBase: string | null, spec: SealedComponentSpec): boolean {
  if (!resolvedBase) return false;
  return resolvedBase === spec.moduleBase || resolvedBase.startsWith(`${spec.moduleBase}/`);
}

function collectLocalDeclarations(sourceFile: ts.SourceFile): Set<string> {
  const declared = new Set<string>();
  for (const statement of sourceFile.statements) {
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
      declared.add(statement.name.text);
    } else if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) declared.add(decl.name.text);
      }
    }
  }
  return declared;
}

function buildLocalSealedBindings(
  root: string,
  srcRoot: string,
  filePath: string,
  relativePath: string,
  sourceFile: ts.SourceFile,
): Map<string, SealedComponentSpec | null> {
  const bindings = new Map<string, SealedComponentSpec | null>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLike(statement.moduleSpecifier)) continue;
    const resolvedBase = resolveImportModuleBase(root, srcRoot, filePath, statement.moduleSpecifier.text);
    const clause = statement.importClause;
    if (!clause) continue;
    if (clause.name && SEALED_BY_NAME.has(clause.name.text)) {
      bindings.set(clause.name.text, null);
    }
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const element of clause.namedBindings.elements) {
        const importedName = element.propertyName ? element.propertyName.text : element.name.text;
        const localName = element.name.text;
        const spec = SEALED_BY_NAME.get(importedName);
        if (spec) {
          bindings.set(localName, matchesSealedModule(resolvedBase, spec) ? spec : null);
        } else if (SEALED_BY_NAME.has(localName)) {
          bindings.set(localName, null);
        }
      }
    }
  }

  for (const localName of collectLocalDeclarations(sourceFile)) {
    const spec = SEALED_BY_NAME.get(localName);
    if (spec && spec.sourceFile !== relativePath && !bindings.has(localName)) {
      bindings.set(localName, null);
    }
  }
  return bindings;
}

function hasExportModifier(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && Boolean(ts.getModifiers(node)?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword));
}

function propertyNameText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return null;
}

function typeRefName(node: ts.TypeReferenceNode | ts.ExpressionWithTypeArguments): string {
  if (ts.isTypeReferenceNode(node)) {
    return ts.isIdentifier(node.typeName)
      ? node.typeName.text
      : ts.isQualifiedName(node.typeName)
        ? node.typeName.right.text
        : '';
  }
  if (ts.isIdentifier(node.expression)) return node.expression.text;
  if (ts.isPropertyAccessExpression(node.expression)) return node.expression.name.text;
  return '';
}

function typeHasOmittedClassName(typeNode: ts.TypeReferenceNode | ts.ExpressionWithTypeArguments): boolean {
  if (typeRefName(typeNode) !== 'Omit' || !typeNode.typeArguments || typeNode.typeArguments.length < 2) return false;
  const omitted = typeNode.typeArguments[1]!;
  if (ts.isLiteralTypeNode(omitted) && ts.isStringLiteralLike(omitted.literal)) {
    return omitted.literal.text === 'className';
  }
  if (ts.isUnionTypeNode(omitted)) {
    return omitted.types.some((member) => ts.isLiteralTypeNode(member) && ts.isStringLiteralLike(member.literal) && member.literal.text === 'className');
  }
  return false;
}

function checkTypeNodeForClassName(
  relativePath: string,
  sourceFile: ts.SourceFile,
  typeNode: ts.TypeNode,
  ownerLabel: string,
  errors: string[],
): void {
  if (ts.isTypeLiteralNode(typeNode)) {
    for (const member of typeNode.members) {
      if (ts.isPropertySignature(member) && propertyNameText(member.name) === 'className') {
        errors.push(`${relativePath}:${lineOfNode(sourceFile, member)} ${ownerLabel} has a sealed visual contract and must not declare a \`className\` prop`);
      }
    }
    return;
  }
  if (ts.isIntersectionTypeNode(typeNode)) {
    for (const part of typeNode.types) {
      checkTypeNodeForClassName(relativePath, sourceFile, part, ownerLabel, errors);
    }
    return;
  }
  if (ts.isParenthesizedTypeNode(typeNode)) {
    checkTypeNodeForClassName(relativePath, sourceFile, typeNode.type, ownerLabel, errors);
    return;
  }
  if (ts.isTypeReferenceNode(typeNode) || ts.isExpressionWithTypeArguments(typeNode)) {
    const typeName = typeRefName(typeNode);
    if (typeName === 'Omit') {
      if (typeHasOmittedClassName(typeNode)) return;
      if (typeNode.typeArguments?.[0]) {
        checkTypeNodeForClassName(relativePath, sourceFile, typeNode.typeArguments[0], ownerLabel, errors);
      }
      return;
    }
    if (typeName === 'ComponentProps' || typeName === 'LinkProps') {
      errors.push(`${relativePath}:${lineOfNode(sourceFile, typeNode)} ${ownerLabel} must omit 'className' from inherited ${typeName} to keep the visual contract sealed`);
    }
  }
}

function checkComponentFirstParam(
  relativePath: string,
  sourceFile: ts.SourceFile,
  componentName: string,
  firstParam: ts.ParameterDeclaration | undefined,
  errors: string[],
): void {
  if (!firstParam) return;
  if (ts.isObjectBindingPattern(firstParam.name)) {
    for (const element of firstParam.name.elements) {
      const propName = element.propertyName && ts.isIdentifier(element.propertyName)
        ? element.propertyName.text
        : ts.isIdentifier(element.name)
          ? element.name.text
          : null;
      if (propName === 'className') {
        errors.push(`${relativePath}:${lineOfNode(sourceFile, element)} ${componentName} has a sealed visual contract and must not accept \`className\``);
      }
    }
  }
  if (firstParam.type) {
    checkTypeNodeForClassName(relativePath, sourceFile, firstParam.type, componentName, errors);
  }
}

function validateSealedDefinitionFile(
  relativePath: string,
  sourceFile: ts.SourceFile,
  specs: readonly SealedComponentSpec[],
  errors: string[],
): void {
  const sealedNames = new Set(specs.map((spec) => spec.name));
  const propsTypeOwners = new Map<string, string>(specs.map((spec) => [`${spec.name}Props`, spec.name]));

  for (const statement of sourceFile.statements) {
    if (ts.isInterfaceDeclaration(statement)) {
      const owner = propsTypeOwners.get(statement.name.text);
      if (!owner) continue;
      for (const member of statement.members) {
        if (ts.isPropertySignature(member) && propertyNameText(member.name) === 'className') {
          errors.push(`${relativePath}:${lineOfNode(sourceFile, member)} ${owner} has a sealed visual contract and must not declare a \`className\` prop`);
        }
      }
      for (const clause of statement.heritageClauses ?? []) {
        for (const heritageType of clause.types) {
          checkTypeNodeForClassName(relativePath, sourceFile, heritageType, statement.name.text, errors);
        }
      }
    } else if (ts.isTypeAliasDeclaration(statement)) {
      const owner = propsTypeOwners.get(statement.name.text);
      if (owner) {
        checkTypeNodeForClassName(relativePath, sourceFile, statement.type, statement.name.text, errors);
      }
    } else if (ts.isFunctionDeclaration(statement) && hasExportModifier(statement) && statement.name && sealedNames.has(statement.name.text)) {
      checkComponentFirstParam(relativePath, sourceFile, statement.name.text, statement.parameters[0], errors);
    } else if (ts.isVariableStatement(statement) && hasExportModifier(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && sealedNames.has(decl.name.text) && decl.initializer && (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))) {
          checkComponentFirstParam(relativePath, sourceFile, decl.name.text, decl.initializer.parameters[0], errors);
        }
      }
    }
  }
}

export async function validateSealedDesignComponents(root: string, errors: string[]): Promise<void> {
  const srcRoot = resolve(root, 'apps/hvac-web/src');
  if (!existsSync(srcRoot)) return;

  for (const sourceFileRel of SEALED_SOURCE_FILES) {
    const absPath = resolve(root, sourceFileRel);
    if (!existsSync(absPath)) continue;
    const source = await readFile(absPath, 'utf8');
    const parsed = parseSourceFile(absPath, source);
    const specs = SEALED_DESIGN_COMPONENTS.filter((spec) => spec.sourceFile === sourceFileRel);
    validateSealedDefinitionFile(sourceFileRel, parsed, specs, errors);
  }

  for (const filePath of await collectTsSources(srcRoot)) {
    const relativePath = repoRelative(root, filePath);
    const source = await readFile(filePath, 'utf8');
    const sourceFile = parseSourceFile(filePath, source);
    const bindings = buildLocalSealedBindings(root, srcRoot, filePath, relativePath, sourceFile);

    const visit = (node: ts.Node): void => {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName)) {
        const localName = node.tagName.text;
        const spec = bindings.has(localName) ? bindings.get(localName) : SEALED_BY_NAME.get(localName);
        if (spec) {
          for (const attribute of node.attributes.properties) {
            if (ts.isJsxAttribute(attribute) && ts.isIdentifier(attribute.name) && attribute.name.text === 'className') {
              const message = spec.customError
                ?? `${spec.name} has a sealed visual contract and does not accept className; use its semantic props or wrap it in a layout container`;
              errors.push(`${relativePath}:${lineOfNode(sourceFile, attribute)} ${message}`);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
}

export async function validateNoRawPaletteColors(root: string, errors: string[]): Promise<void> {
  const roots = [
    resolve(root, 'apps/hvac-web/src/features'),
    resolve(root, 'apps/hvac-web/src/routes'),
    resolve(root, 'apps/hvac-web/src/blocks'),
    resolve(root, 'apps/hvac-web/src/components/hvac'),
  ];

  for (const scanRoot of roots) {
    for (const filePath of await collectTsSources(scanRoot)) {
      const relativePath = repoRelative(root, filePath);
      const source = await readFile(filePath, 'utf8');
      const sourceFile = parseSourceFile(filePath, source);

      forEachStyleToken(sourceFile, (line, rawToken, baseToken) => {
        if (RAW_PALETTE_UTILITY_RE.test(baseToken)) {
          errors.push(`${relativePath}:${line} avoid raw Tailwind palette class \`${rawToken}\`; use semantic colour tokens from DESIGN.md §2.1`);
        } else if (HARDCODED_COLOR_ARBITRARY_RE.test(baseToken)) {
          errors.push(`${relativePath}:${line} avoid hardcoded colour class \`${rawToken}\`; use semantic CSS variable tokens from DESIGN.md §2.1`);
        }
      });
    }
  }
}

export async function collectArbitraryStyleInventory(root: string): Promise<ArbitraryStyleInventory> {
  const roots = [
    resolve(root, 'apps/hvac-web/src/features'),
    resolve(root, 'apps/hvac-web/src/routes'),
  ];
  const perFile = new Map<string, number>();
  const samples = new Map<string, ArbitraryStyleSample[]>();
  let total = 0;

  for (const scanRoot of roots) {
    for (const filePath of await collectTsSources(scanRoot)) {
      const relativePath = repoRelative(root, filePath);
      const source = await readFile(filePath, 'utf8');
      const sourceFile = parseSourceFile(filePath, source);
      let fileCount = 0;
      const fileSamples: ArbitraryStyleSample[] = [];

      forEachStyleToken(sourceFile, (line, rawToken, baseToken) => {
        const match = ARBITRARY_STYLE_TOKEN_RE.exec(baseToken);
        if (!match) return;
        const inner = match[1]!;
        if (inner.includes('var(') || inner.includes('calc(')) return;
        if (HARDCODED_COLOR_ARBITRARY_RE.test(baseToken)) return;
        fileCount += 1;
        if (fileSamples.length < 3) {
          fileSamples.push({ line, token: rawToken });
        }
      });

      if (fileCount > 0) {
        perFile.set(relativePath, fileCount);
        samples.set(relativePath, fileSamples);
        total += fileCount;
      }
    }
  }

  return { total, perFile, samples };
}

export async function validateArbitraryStyleRatchet(root: string, errors: string[]): Promise<void> {
  const featureRoot = resolve(root, 'apps/hvac-web/src/features');
  const routeRoot = resolve(root, 'apps/hvac-web/src/routes');
  if (!existsSync(featureRoot) && !existsSync(routeRoot)) return;

  const baselinePath = resolve(root, WEB_ARBITRARY_STYLE_BASELINE_PATH);
  if (!existsSync(baselinePath)) {
    errors.push(`${WEB_ARBITRARY_STYLE_BASELINE_PATH} is missing; add the arbitrary Tailwind style token baseline file`);
    return;
  }

  const baseline = JSON.parse(await readFile(baselinePath, 'utf8')) as ArbitraryStyleBaseline;
  if (
    baseline?.schemaVersion !== 1
    || baseline?.policy !== 'web-arbitrary-style-token-ratchet'
    || !Number.isInteger(baseline.maxTotal)
    || !baseline.legacyFileCaps
    || typeof baseline.legacyFileCaps !== 'object'
  ) {
    errors.push(`${WEB_ARBITRARY_STYLE_BASELINE_PATH}: invalid or unsupported baseline schema`);
    return;
  }

  const inventory = await collectArbitraryStyleInventory(root);

  for (const [relativePath, count] of [...inventory.perFile.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const cap = baseline.legacyFileCaps[relativePath];
    const sample = inventory.samples.get(relativePath)?.[0];
    const sampleHint = sample ? ` (e.g. line ${sample.line} \`${sample.token}\`)` : '';

    if (cap === undefined) {
      errors.push(`${relativePath} introduces ${count} arbitrary Tailwind style token(s)${sampleHint}; use semantic tokens from docs/architecture/web-design-system-index.md (e.g. text-micro, text-metric-lg, rounded-xl)`);
    } else if (cap <= 0) {
      errors.push(`${WEB_ARBITRARY_STYLE_BASELINE_PATH}: stale non-positive cap ${cap} for ${relativePath}; remove it`);
    } else if (count > cap) {
      errors.push(`${relativePath} arbitrary Tailwind style tokens grew from ${cap} to ${count}${sampleHint} (${WEB_ARBITRARY_STYLE_BASELINE_PATH}); replace with semantic design tokens`);
    } else if (count < cap) {
      errors.push(`${relativePath} arbitrary Tailwind style tokens dropped from ${cap} to ${count}; tighten ${WEB_ARBITRARY_STYLE_BASELINE_PATH}`);
    }
  }

  for (const [legacyPath, cap] of Object.entries(baseline.legacyFileCaps).sort(([a], [b]) => a.localeCompare(b))) {
    if (!Number.isInteger(cap) || cap <= 0) {
      if (!inventory.perFile.has(legacyPath)) {
        errors.push(`${WEB_ARBITRARY_STYLE_BASELINE_PATH}: stale non-positive cap ${cap} for ${legacyPath}; remove it`);
      }
      continue;
    }
    if (!inventory.perFile.has(legacyPath)) {
      errors.push(`${WEB_ARBITRARY_STYLE_BASELINE_PATH}: stale entry for ${legacyPath} (0 arbitrary style tokens remain); remove it`);
    }
  }

  if (inventory.total > baseline.maxTotal) {
    errors.push(`apps/hvac-web/src arbitrary Tailwind style tokens grew from ${baseline.maxTotal} to ${inventory.total} (${WEB_ARBITRARY_STYLE_BASELINE_PATH}); use semantic design tokens instead`);
  } else if (inventory.total < baseline.maxTotal) {
    errors.push(`apps/hvac-web/src arbitrary Tailwind style tokens dropped from ${baseline.maxTotal} to ${inventory.total}; tighten ${WEB_ARBITRARY_STYLE_BASELINE_PATH}`);
  }
}
