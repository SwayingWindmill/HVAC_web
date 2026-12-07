import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { matchingIgnoreRule } from './pack-options.test.ts';

interface IgnoreEntry {
  readonly type: string;
  readonly value: string;
}

interface AppJson {
  readonly pages?: readonly string[];
  readonly tabBar?: {
    readonly list?: readonly { readonly pagePath?: string }[];
  };
}

interface ProjectConfig {
  readonly miniprogramRoot?: string;
  readonly packOptions?: {
    readonly ignore?: readonly IgnoreEntry[];
  };
}

interface PackageManifest {
  readonly dependencies?: Readonly<Record<string, string>>;
}

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FORBIDDEN_GLOBALS = new Set(['EventSource', 'TextDecoder']);
const FORBIDDEN_LOCALE_METHODS = new Set(['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']);
const SECRET_KEY_PATTERN = /^(?:AppSecret|appSecret|app_secret)$/;

const toPosixPath = (value: string): string => value.replace(/\\/g, '/');

const collectFilesByExtension = (directory: string, ext: string): string[] => {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFilesByExtension(entryPath, ext));
    } else if (entry.isFile() && entry.name.endsWith(ext) && (!entry.name.endsWith('.d.ts') || ext !== '.ts')) {
      files.push(entryPath);
    }
  }
  return files.sort();
};

const isDeclarationIdentifier = (node: ts.Identifier): boolean => {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (ts.isQualifiedName(parent) && parent.right === node) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isPropertySignature(parent) && parent.name === node) return true;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return true;
  if (
    (ts.isVariableDeclaration(parent)
      || ts.isParameter(parent)
      || ts.isFunctionDeclaration(parent)
      || ts.isClassDeclaration(parent)
      || ts.isInterfaceDeclaration(parent)
      || ts.isTypeAliasDeclaration(parent)
      || ts.isImportSpecifier(parent)
      || ts.isImportClause(parent))
    && parent.name === node
  ) {
    return true;
  }
  return false;
};

const lineOf = (sourceFile: ts.SourceFile, node: ts.Node): number =>
  sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

export function findMiniprogramRuntimeViolations({
  tsFiles,
  wxmlFiles,
  jsonFiles,
  appJson,
  ignoreRules,
  packageManifest,
}: {
  tsFiles: ReadonlyMap<string, string>;
  wxmlFiles: ReadonlyMap<string, string>;
  jsonFiles: ReadonlyMap<string, string>;
  appJson: AppJson;
  ignoreRules: readonly IgnoreEntry[];
  packageManifest: PackageManifest;
}): string[] {
  const violations: string[] = [];

  if (Object.keys(packageManifest.dependencies ?? {}).length > 0) {
    violations.push('package.json: runtime dependencies are forbidden (miniprogram does not run npm build)');
  }

  for (const pagePath of appJson.pages ?? []) {
    const rule = matchingIgnoreRule(`${pagePath}.ts`, ignoreRules);
    if (rule) {
      violations.push(`app.json: page "${pagePath}" is excluded by packOptions.ignore (${rule.type}: ${rule.value})`);
    }
  }
  for (const item of appJson.tabBar?.list ?? []) {
    if (!item.pagePath) continue;
    const rule = matchingIgnoreRule(`${item.pagePath}.ts`, ignoreRules);
    if (rule) {
      violations.push(`app.json: tabBar page "${item.pagePath}" is excluded by packOptions.ignore (${rule.type}: ${rule.value})`);
    }
  }

  for (const [relPath, source] of [...tsFiles.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const sourceFile = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) {
        if (FORBIDDEN_GLOBALS.has(node.text) && !isDeclarationIdentifier(node)) {
          violations.push(`${relPath}:${lineOf(sourceFile, node)}: WeChat runtime lacks ${node.text}`);
        }
        if (SECRET_KEY_PATTERN.test(node.text)) {
          violations.push(`${relPath}:${lineOf(sourceFile, node)}: AppSecret symbol "${node.text}" must never enter the miniprogram`);
        }
      }

      if (ts.isStringLiteralLike(node) && SECRET_KEY_PATTERN.test(node.text)) {
        violations.push(`${relPath}:${lineOf(sourceFile, node)}: AppSecret literal "${node.text}" must never enter the miniprogram`);
      }

      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const obj = node.expression.expression;
        const prop = node.expression.name.text;
        if (FORBIDDEN_LOCALE_METHODS.has(prop)) {
          violations.push(`${relPath}:${lineOf(sourceFile, node)}: avoid .${prop}(); format numbers and dates with lib/format.ts or lib/today.ts`);
        }
        if (
          relPath !== 'lib/platform.ts'
          && ts.isIdentifier(obj)
          && obj.text === 'wx'
          && prop === 'request'
        ) {
          violations.push(`${relPath}:${lineOf(sourceFile, node)}: call lib/gateway.ts instead of direct wx.request()`);
        }
      }

      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }

  for (const [relPath, rawWxml] of [...wxmlFiles.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const stripped = rawWxml.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '));
    for (const match of stripped.matchAll(/<canvas(?=\s|>|\/)/gi)) {
      const line = stripped.slice(0, match.index ?? 0).split('\n').length;
      violations.push(`${relPath}:${line}: avoid <canvas> in miniprogram templates; use SVG image helpers such as lib/line-image.ts`);
    }
  }

  for (const [relPath, rawJson] of [...jsonFiles.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (/["'](?:AppSecret|appSecret|app_secret)["']/.test(rawJson)) {
      violations.push(`${relPath}: AppSecret key must never enter miniprogram configuration`);
    }
  }

  return violations;
}

test('miniprogram runtime guardrails hold across pages, WXML, package.json, and source files', () => {
  const projectConfig = JSON.parse(readFileSync(resolve(appRoot, 'project.config.json'), 'utf8')) as ProjectConfig;
  const ignoreRules = projectConfig.packOptions?.ignore ?? [];
  assert.ok(matchingIgnoreRule('pages/assistant/index.ts', ignoreRules) !== null, 'pages/assistant must remain excluded in packOptions.ignore');
  assert.ok(matchingIgnoreRule('pages/assistant-history/index.ts', ignoreRules) !== null, 'pages/assistant-history must remain excluded in packOptions.ignore');

  const appJson = JSON.parse(readFileSync(resolve(appRoot, 'miniprogram/app.json'), 'utf8')) as AppJson;
  const packageManifest = JSON.parse(readFileSync(resolve(appRoot, 'package.json'), 'utf8')) as PackageManifest;
  const miniprogramDir = resolve(appRoot, projectConfig.miniprogramRoot ?? 'miniprogram');

  const tsFiles = new Map<string, string>();
  for (const file of collectFilesByExtension(miniprogramDir, '.ts')) {
    tsFiles.set(toPosixPath(relative(miniprogramDir, file)), readFileSync(file, 'utf8'));
  }
  const wxmlFiles = new Map<string, string>();
  for (const file of collectFilesByExtension(miniprogramDir, '.wxml')) {
    wxmlFiles.set(toPosixPath(relative(miniprogramDir, file)), readFileSync(file, 'utf8'));
  }
  const jsonFiles = new Map<string, string>();
  for (const file of collectFilesByExtension(miniprogramDir, '.json')) {
    jsonFiles.set(toPosixPath(relative(miniprogramDir, file)), readFileSync(file, 'utf8'));
  }

  const violations = findMiniprogramRuntimeViolations({
    tsFiles,
    wxmlFiles,
    jsonFiles,
    appJson,
    ignoreRules,
    packageManifest,
  });

  assert.deepEqual(violations, []);
});

test('miniprogram runtime guardrails catch assistant review exposure, forbidden globals, toLocaleString, canvas, raw wx.request, AppSecret, and npm deps', () => {
  const violations = findMiniprogramRuntimeViolations({
    tsFiles: new Map<string, string>([
      ['lib/platform.ts', 'export const ok = () => wx.request({ url: "https://example.com" });\n'],
      [
        'pages/overview/index.ts',
        [
          '// comments mentioning EventSource or TextDecoder are ignored',
          'const sse = new EventSource("/events");',
          'const dec = new TextDecoder();',
          'const fmt = (123).toLocaleString();',
          'const secret = { appSecret: "nope" };',
          'wx.request({ url: "https://bypass" });',
          'export { sse, dec, fmt, secret };',
        ].join('\n'),
      ],
    ]),
    wxmlFiles: new Map<string, string>([
      ['pages/overview/index.wxml', '<!-- <canvas /> -->\n<view><canvas canvas-id="bad" /></view>\n'],
    ]),
    jsonFiles: new Map<string, string>([
      ['pages/overview/index.json', '{"app_secret":"bad"}\n'],
    ]),
    appJson: {
      pages: ['pages/overview/index', 'pages/assistant/index'],
      tabBar: { list: [{ pagePath: 'pages/assistant/index' }] },
    },
    ignoreRules: [{ type: 'folder', value: 'pages/assistant' }],
    packageManifest: { dependencies: { marked: '^1.0.0' } },
  });

  assert.equal(violations.length, 10, violations.join('\n'));
  assert.ok(violations.some((v) => v.includes('runtime dependencies are forbidden')));
  assert.ok(violations.some((v) => v.includes('page "pages/assistant/index" is excluded')));
  assert.ok(violations.some((v) => v.includes('tabBar page "pages/assistant/index" is excluded')));
  assert.ok(violations.some((v) => v.includes('WeChat runtime lacks EventSource')));
  assert.ok(violations.some((v) => v.includes('WeChat runtime lacks TextDecoder')));
  assert.ok(violations.some((v) => v.includes('avoid .toLocaleString()')));
  assert.ok(violations.some((v) => v.includes('AppSecret symbol "appSecret"')));
  assert.ok(violations.some((v) => v.includes('call lib/gateway.ts instead of direct wx.request()')));
  assert.ok(violations.some((v) => v.includes('avoid <canvas> in miniprogram templates')));
  assert.ok(violations.some((v) => v.includes('AppSecret key must never enter miniprogram configuration')));
});
