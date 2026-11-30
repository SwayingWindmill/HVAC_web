import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { SEALED_DESIGN_COMPONENTS } from './lib/design-system-style-contracts.ts';

const scriptPath = fileURLToPath(import.meta.url);
const defaultRoot = resolve(dirname(scriptPath), '..');

const JSON_INDEX_REL = 'apps/hvac-web/design-system-index.json';
const MD_INDEX_REL = 'docs/architecture/web-design-system-index.md';

const SEALED_NAME_SET = new Set(SEALED_DESIGN_COMPONENTS.map((spec) => spec.name));
const LAYOUT_ONLY_NAMES = new Set(['Panel', 'Main']);

export type StyleContractKind = 'sealed' | 'layout-only' | 'open';

export interface TypographyTokenEntry {
  readonly token: string;
  readonly className: string;
  readonly fontSize: string;
  readonly lineHeight: string | null;
  readonly letterSpacing: string | null;
  readonly note?: string;
}

export interface ScaleTokenEntry {
  readonly token: string;
  readonly className: string;
  readonly value: string;
}

export interface ColorTokenEntry {
  readonly name: string;
  readonly group: string;
  readonly role: string;
  readonly light: string | null;
  readonly dark: string | null;
  readonly against?: string;
  readonly contrastUse?: string;
}

export interface ReplacementHint {
  readonly legacy: string;
  readonly semantic: string;
  readonly scope: string;
}

export interface ComponentPropEntry {
  readonly name: string;
  readonly required: boolean;
  readonly type: string;
  readonly description?: string;
}

export interface SharedComponentEntry {
  readonly name: string;
  readonly layer: 'hvac' | 'block' | 'layout' | 'shared';
  readonly importPath: string;
  readonly sourceFile: string;
  readonly styleContract: StyleContractKind;
  readonly description: string;
  readonly inheritedProps?: string;
  readonly props: readonly ComponentPropEntry[];
}

export interface UiPrimitiveEntry {
  readonly importPath: string;
  readonly exports: readonly string[];
  readonly variants: Readonly<Record<string, readonly string[]>>;
  readonly note?: string;
}

export interface SkeletonLayerEntry {
  readonly layer: string;
  readonly slot: string;
  readonly rule: string;
}

export interface PageArchetypeEntry {
  readonly name: string;
  readonly question: string;
  readonly skeletonHighlights: string;
  readonly pages: string;
  readonly recommendedComponents: readonly string[];
}

export interface DesignSystemIndex {
  readonly schemaVersion: 1;
  readonly tokens: {
    readonly fonts: Readonly<Record<string, string>>;
    readonly easings: Readonly<Record<string, string>>;
    readonly layoutVars: Readonly<Record<string, string>>;
    readonly typography: readonly TypographyTokenEntry[];
    readonly radii: readonly ScaleTokenEntry[];
    readonly containers: readonly ScaleTokenEntry[];
    readonly elevations: readonly ScaleTokenEntry[];
    readonly colors: readonly ColorTokenEntry[];
    readonly arbitraryReplacements: readonly ReplacementHint[];
  };
  readonly sharedComponents: readonly SharedComponentEntry[];
  readonly uiPrimitives: readonly UiPrimitiveEntry[];
  readonly pageArchitecture: {
    readonly skeletonOrder: readonly SkeletonLayerEntry[];
    readonly archetypes: readonly PageArchetypeEntry[];
    readonly aiWorkflow: readonly string[];
    readonly escalationLadder: readonly string[];
  };
}

function repoRelative(root: string, filePath: string): string {
  return relative(root, filePath).replaceAll('\\', '/');
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function readUtf8IfExists(absPath: string): string | null {
  if (!existsSync(absPath)) return null;
  return readFileSync(absPath, 'utf8').replaceAll('\r\n', '\n');
}

function listFilesSorted(dirPath: string, matcher: (name: string) => boolean): string[] {
  if (!existsSync(dirPath)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const abs = resolve(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesSorted(abs, matcher));
    } else if (entry.isFile() && matcher(entry.name)) {
      results.push(abs);
    }
  }
  return results.sort();
}

function extractCssBlock(css: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(css);
  if (!match) return '';
  const openBrace = css.indexOf('{', match.index);
  if (openBrace === -1) return '';
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return '';
}

function parseCssCustomProperties(block: string): Map<string, string> {
  const withoutComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
  const vars = new Map<string, string>();
  for (const match of withoutComments.matchAll(/(--[A-Za-z0-9-]+)\s*:\s*([^;{}]+);/g)) {
    vars.set(match[1]!, normalizeText(match[2]!));
  }
  return vars;
}

interface ParsedDesignTokenMeta {
  readonly group: string;
  readonly role: string;
  readonly against: string;
  readonly use: string;
}

function parseDesignTokenMetadata(root: string): Map<string, ParsedDesignTokenMeta> {
  const absPath = resolve(root, 'apps/hvac-web/src/features/system/design-system/design-tokens.ts');
  const source = readUtf8IfExists(absPath);
  const metadata = new Map<string, ParsedDesignTokenMeta>();
  if (!source) return metadata;

  const sourceFile = ts.createSourceFile(absPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const readStringProp = (obj: ts.ObjectLiteralExpression, key: string): string => {
    for (const prop of obj.properties) {
      if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === key) {
        if (ts.isStringLiteralLike(prop.initializer)) return prop.initializer.text;
        if (ts.isPropertyAccessExpression(prop.initializer)) return prop.initializer.name.text;
      }
    }
    return '';
  };

  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const decl of statement.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.name.text !== 'TOKEN_GROUPS' || !decl.initializer) continue;
      const init = ts.isAsExpression(decl.initializer) ? decl.initializer.expression : decl.initializer;
      if (!ts.isArrayLiteralExpression(init)) continue;
      for (const groupNode of init.elements) {
        if (!ts.isObjectLiteralExpression(groupNode)) continue;
        const groupTitle = readStringProp(groupNode, 'title');
        const tokensProp = groupNode.properties.find(
          (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'tokens',
        );
        if (!tokensProp || !ts.isArrayLiteralExpression(tokensProp.initializer)) continue;
        for (const tokenNode of tokensProp.initializer.elements) {
          if (!ts.isObjectLiteralExpression(tokenNode)) continue;
          const name = readStringProp(tokenNode, 'name');
          if (!name || metadata.has(name)) continue;
          metadata.set(name, {
            group: groupTitle,
            role: readStringProp(tokenNode, 'role'),
            against: readStringProp(tokenNode, 'against'),
            use: readStringProp(tokenNode, 'use'),
          });
        }
      }
    }
  }
  return metadata;
}

const FALLBACK_COLOR_META: Readonly<Record<string, { readonly group: string; readonly role: string }>> = {
  background: { group: '表面', role: '页面画布底色' },
  card: { group: '表面', role: '白色面板底色' },
  popover: { group: '表面', role: '浮层与菜单底色' },
  secondary: { group: '表面', role: '表头与分段控件底色' },
  muted: { group: '表面', role: '次级底色' },
  accent: { group: '表面', role: '悬停与浅高亮底色' },
  'popover-foreground': { group: '文字与界面', role: '浮层正文' },
  'accent-foreground': { group: '文字与界面', role: '悬停高亮文字' },
  divider: { group: '边框与焦点', role: '面板内部分隔线' },
  input: { group: '边框与焦点', role: '输入框与控件边框' },
  'input-hover': { group: '边框与焦点', role: '控件悬停边框' },
  'ring-soft': { group: '边框与焦点', role: '键盘焦点 3px 外圈' },
  'primary-hover': { group: '品牌与操作', role: '主操作悬停色' },
  'primary-soft': { group: '品牌与操作', role: '主强调浅底色' },
  'primary-line': { group: '品牌与操作', role: '主强调浅边框' },
  destructive: { group: '状态', role: '故障与危险操作主色' },
  'destructive-hover': { group: '状态', role: '危险按钮悬停色' },
  'destructive-ring': { group: '状态', role: '危险焦点外圈' },
  'success-soft': { group: '状态', role: '正常状态浅底色' },
  'warning-soft': { group: '状态', role: '预警状态浅底色' },
  'destructive-soft': { group: '状态', role: '故障状态浅底色' },
  information: { group: '状态', role: '信息状态色（同 primary）' },
  'chart-grid': { group: '图表', role: '图表网格线' },
  'chart-axis': { group: '图表', role: '图表坐标轴线' },
  'chart-fill': { group: '图表', role: '面积图浅填充' },
  'chart-now': { group: '图表', role: '当前时刻参考线' },
  'chart-inactive': { group: '图表', role: '未选中/完整状态中性填充' },
  'heat-0': { group: '热力图', role: '极低热力格底色' },
  'heat-1': { group: '热力图', role: '较低热力格底色' },
  'heat-2': { group: '热力图', role: '中等热力格底色' },
  'heat-3': { group: '热力图', role: '高热力格底色' },
  sidebar: { group: '侧栏', role: '侧栏背景' },
  'sidebar-accent': { group: '侧栏', role: '侧栏当前项底色' },
  'sidebar-accent-foreground': { group: '侧栏', role: '侧栏当前项文字' },
  'sidebar-border': { group: '侧栏', role: '侧栏边框' },
  'sidebar-primary': { group: '侧栏', role: '侧栏主色' },
  'sidebar-primary-foreground': { group: '侧栏', role: '侧栏主色文字' },
  'sidebar-ring': { group: '侧栏', role: '侧栏焦点环' },
  overlay: { group: '浮层', role: '模态框遮罩' },
  tooltip: { group: '浮层', role: '反色提示底色' },
  'tooltip-foreground': { group: '浮层', role: '反色提示文字' },
};

function extractTokens(root: string): DesignSystemIndex['tokens'] {
  const css = readUtf8IfExists(resolve(root, 'apps/hvac-web/src/global.css')) ?? '';
  const themeVars = parseCssCustomProperties(extractCssBlock(css, /@theme\s+inline\b/));
  const lightVars = parseCssCustomProperties(extractCssBlock(css, /(?:^|\n):root\s*\{/));
  const darkVars = parseCssCustomProperties(extractCssBlock(css, /(?:^|\n)\.dark\s*\{/));
  const tokenMeta = parseDesignTokenMetadata(root);

  const fonts: Record<string, string> = {};
  const easings: Record<string, string> = {};
  const layoutVars: Record<string, string> = {};
  const typographyMap = new Map<string, { fontSize?: string; lineHeight?: string; letterSpacing?: string }>();
  const radii: ScaleTokenEntry[] = [];
  const containers: ScaleTokenEntry[] = [];
  const elevations: ScaleTokenEntry[] = [];

  for (const [key, value] of themeVars) {
    if (key.startsWith('--font-')) {
      fonts[key] = value;
    } else if (key.startsWith('--ease-')) {
      easings[key] = value;
    } else if (key.startsWith('--text-')) {
      const propMatch = /^--text-([a-z0-9-]+?)(?:--(line-height|letter-spacing))?$/.exec(key);
      if (!propMatch) continue;
      const scaleName = propMatch[1]!;
      const subProp = propMatch[2];
      const entry = typographyMap.get(scaleName) ?? {};
      if (subProp === 'line-height') entry.lineHeight = value;
      else if (subProp === 'letter-spacing') entry.letterSpacing = value;
      else entry.fontSize = value;
      typographyMap.set(scaleName, entry);
    } else if (key.startsWith('--radius-')) {
      const name = key.slice('--radius-'.length);
      radii.push({ token: key, className: `rounded-${name}`, value });
    } else if (key.startsWith('--container-')) {
      const name = key.slice('--container-'.length);
      containers.push({ token: key, className: `max-w-${name}`, value });
    } else if (key.startsWith('--shadow-')) {
      const name = key.slice('--shadow-'.length);
      elevations.push({ token: key, className: `shadow-${name}`, value });
    }
  }

  for (const layoutKey of ['--header-height', '--aside-width']) {
    const val = lightVars.get(layoutKey);
    if (val) layoutVars[layoutKey] = val;
  }

  const typographyNotes: Readonly<Record<string, string>> = {
    micro: '单位、坐标轴、徽章、键位',
    xs: '说明、元信息、字段标签',
    sm: '正文、表格、菜单、按钮',
    title: '面板标题、小节标题',
    'metric-md': '卡内次数值、详情事实',
    'metric-lg': '指标页签与数字条主数值',
    display: '仅限 PageHeader / 登录页主标题（禁止他处使用）',
  };

  const typography: TypographyTokenEntry[] = [...typographyMap.entries()]
    .filter(([, v]) => Boolean(v.fontSize))
    .map(([name, v]) => ({
      token: `--text-${name}`,
      className: `text-${name}`,
      fontSize: v.fontSize!,
      lineHeight: v.lineHeight ?? null,
      letterSpacing: v.letterSpacing ?? null,
      ...(typographyNotes[name] ? { note: typographyNotes[name] } : {}),
    }));

  const colorNames = new Set<string>();
  for (const varName of [...lightVars.keys(), ...darkVars.keys()]) {
    const clean = varName.slice(2);
    if (clean === 'header-height' || clean === 'aside-width' || clean.startsWith('elevation-')) continue;
    colorNames.add(clean);
  }

  const colors: ColorTokenEntry[] = [...colorNames].map((name) => {
    const meta = tokenMeta.get(name);
    const fallback = FALLBACK_COLOR_META[name];
    return {
      name,
      group: meta?.group ?? fallback?.group ?? '其他',
      role: meta?.role ?? fallback?.role ?? name,
      light: lightVars.get(`--${name}`) ?? null,
      dark: darkVars.get(`--${name}`) ?? null,
      ...(meta ? { against: meta.against, contrastUse: meta.use } : {}),
    };
  });

  const arbitraryReplacements: ReplacementHint[] = [
    { legacy: 'text-[11px] leading-4 / text-[11px]', semantic: 'text-micro', scope: '单位、角标、状态徽章、坐标轴' },
    { legacy: 'text-[12px] leading-[18px]', semantic: 'text-xs', scope: '说明文字、标签、元信息' },
    { legacy: 'text-[13px] leading-5', semantic: 'text-sm', scope: '正文、表格、按钮、菜单' },
    { legacy: 'text-[14px] leading-5', semantic: 'text-title', scope: '面板标题、小节标题' },
    { legacy: 'text-base leading-[22px] tracking-[-0.02em]', semantic: 'text-metric-md', scope: '次级指标数值' },
    { legacy: 'text-[24px] leading-[29px] tracking-[-0.03em]', semantic: 'text-metric-lg', scope: '主数值、数字条主项' },
    { legacy: 'text-[26px] leading-[30px] tracking-[-0.03em]', semantic: 'text-display', scope: '仅限 PageHeader 与 SignInPage' },
    { legacy: 'rounded-[10px]', semantic: 'rounded-xl', scope: '面板、卡片、设备块、浮层' },
    { legacy: 'grid-cols-[minmax(0,1fr)_352px]', semantic: 'grid-cols-[minmax(0,1fr)_var(--aside-width)]', scope: '带固定右栏的主区布局' },
    { legacy: 'max-w-[480px] / max-w-[560px] / max-w-[640px]', semantic: 'max-w-sheet / max-w-dialog / max-w-sheet-wide', scope: '侧栏 Sheet 与表单对话框' },
  ];

  return {
    fonts,
    easings,
    layoutVars,
    typography,
    radii,
    containers,
    elevations,
    colors,
    arbitraryReplacements,
  };
}

function cleanJsDocSummary(rawComment: string | undefined): string {
  if (!rawComment) return '';
  const body = rawComment
    .replace(/^\/\*\*/, '')
    .replace(/\*\/$/, '')
    .split('\n')
    .map((line) => line.replace(/^\s*\*\s?/, '').trim())
    .filter((line) => line && !line.startsWith('@'))
    .join(' ');
  return normalizeText(body);
}

function getLeadingDocComment(source: string, node: ts.Node): string {
  const ranges = ts.getLeadingCommentRanges(source, node.getFullStart());
  if (!ranges || ranges.length === 0) return '';
  for (let i = ranges.length - 1; i >= 0; i -= 1) {
    const raw = source.slice(ranges[i]!.pos, ranges[i]!.end);
    if (raw.startsWith('/**')) return cleanJsDocSummary(raw);
  }
  return '';
}

function collectNamedTypeMap(sourceFile: ts.SourceFile): Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration> {
  const map = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>();
  for (const statement of sourceFile.statements) {
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
      map.set(statement.name.text, statement);
    }
  }
  return map;
}

function extractPropsFromMembers(
  source: string,
  sourceFile: ts.SourceFile,
  members: readonly ts.TypeElement[],
): ComponentPropEntry[] {
  const props: ComponentPropEntry[] = [];
  for (const member of members) {
    if (!ts.isPropertySignature(member)) continue;
    const name = ts.isIdentifier(member.name) || ts.isStringLiteralLike(member.name)
      ? member.name.text
      : member.name.getText(sourceFile);
    const required = !member.questionToken;
    const typeText = member.type ? normalizeText(member.type.getText(sourceFile)) : 'unknown';
    const description = getLeadingDocComment(source, member);
    props.push({
      name,
      required,
      type: typeText,
      ...(description ? { description } : {}),
    });
  }
  return props;
}

function resolvePropsFromTypeNode(
  source: string,
  sourceFile: ts.SourceFile,
  typeNode: ts.TypeNode | undefined,
  namedTypes: ReadonlyMap<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>,
  seen: Set<string>,
): { props: ComponentPropEntry[]; inherited: string[] } {
  if (!typeNode) return { props: [], inherited: [] };

  if (ts.isTypeLiteralNode(typeNode)) {
    return { props: extractPropsFromMembers(source, sourceFile, typeNode.members), inherited: [] };
  }
  if (ts.isParenthesizedTypeNode(typeNode)) {
    return resolvePropsFromTypeNode(source, sourceFile, typeNode.type, namedTypes, seen);
  }
  if (ts.isIntersectionTypeNode(typeNode)) {
    const props: ComponentPropEntry[] = [];
    const inherited: string[] = [];
    for (const part of typeNode.types) {
      const sub = resolvePropsFromTypeNode(source, sourceFile, part, namedTypes, seen);
      props.push(...sub.props);
      inherited.push(...sub.inherited);
    }
    return { props, inherited };
  }
  if (ts.isTypeReferenceNode(typeNode)) {
    const typeName = ts.isIdentifier(typeNode.typeName)
      ? typeNode.typeName.text
      : typeNode.typeName.getText(sourceFile);
    if (!seen.has(typeName) && namedTypes.has(typeName)) {
      seen.add(typeName);
      const decl = namedTypes.get(typeName)!;
      if (ts.isInterfaceDeclaration(decl)) {
        const props = extractPropsFromMembers(source, sourceFile, decl.members);
        const inherited: string[] = [];
        for (const clause of decl.heritageClauses ?? []) {
          for (const ht of clause.types) {
            inherited.push(normalizeText(ht.getText(sourceFile)));
          }
        }
        return { props, inherited };
      }
      return resolvePropsFromTypeNode(source, sourceFile, decl.type, namedTypes, seen);
    }
    return { props: [], inherited: [normalizeText(typeNode.getText(sourceFile))] };
  }
  return { props: [], inherited: [] };
}

function resolveCanonicalImportPath(root: string, filePath: string): string {
  const dir = dirname(filePath);
  const fileBase = basename(filePath).replace(/\.(?:tsx|ts)$/, '');
  const indexContent = readUtf8IfExists(resolve(dir, 'index.ts'));
  if (indexContent && (indexContent.includes(`./${fileBase}'`) || indexContent.includes(`./${fileBase}"`))) {
    return `@/${repoRelative(resolve(root, 'apps/hvac-web/src'), dir)}`;
  }
  return `@/${repoRelative(resolve(root, 'apps/hvac-web/src'), filePath).replace(/\.(?:tsx|ts)$/, '')}`;
}

function inferComponentLayer(relativePath: string): SharedComponentEntry['layer'] {
  if (relativePath.startsWith('apps/hvac-web/src/components/hvac/')) return 'hvac';
  if (relativePath.startsWith('apps/hvac-web/src/blocks/')) return 'block';
  if (relativePath.startsWith('apps/hvac-web/src/components/layout/')) return 'layout';
  return 'shared';
}

function extractComponentsFromFile(root: string, filePath: string): SharedComponentEntry[] {
  const source = readUtf8IfExists(filePath);
  if (!source) return [];
  const relativePath = repoRelative(root, filePath);
  const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const namedTypes = collectNamedTypeMap(sourceFile);
  const importPath = resolveCanonicalImportPath(root, filePath);
  const layer = inferComponentLayer(relativePath);

  const exportedNames = new Set<string>();
  const functionDecls = new Map<string, ts.FunctionDeclaration>();
  const varDecls = new Map<string, { node: ts.VariableStatement; fn: ts.ArrowFunction | ts.FunctionExpression }>();

  for (const statement of sourceFile.statements) {
    const isExported = ts.canHaveModifiers(statement)
      && Boolean(ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      functionDecls.set(statement.name.text, statement);
      if (isExported) exportedNames.add(statement.name.text);
    } else if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer && (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))) {
          varDecls.set(decl.name.text, { node: statement, fn: decl.initializer });
          if (isExported) exportedNames.add(decl.name.text);
        }
      }
    } else if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const el of statement.exportClause.elements) {
        const origName = el.propertyName ? el.propertyName.text : el.name.text;
        if (/^[A-Z]/.test(origName)) exportedNames.add(origName);
      }
    }
  }

  const results: SharedComponentEntry[] = [];
  for (const name of exportedNames) {
    if (!/^[A-Z]/.test(name)) continue;
    const fnDecl = functionDecls.get(name);
    const varDecl = varDecls.get(name);
    const paramType = fnDecl?.parameters[0]?.type ?? varDecl?.fn.parameters[0]?.type;
    const docNode = fnDecl ?? varDecl?.node;
    const description = docNode ? getLeadingDocComment(source, docNode) : '';

    const fallbackPropsNode = namedTypes.get(`${name}Props`);
    const resolved = paramType
      ? resolvePropsFromTypeNode(source, sourceFile, paramType, namedTypes, new Set())
      : fallbackPropsNode
        ? resolvePropsFromTypeNode(
          source,
          sourceFile,
          ts.factory.createTypeReferenceNode(`${name}Props`),
          namedTypes,
          new Set(),
        )
        : { props: [], inherited: [] };

    const styleContract: StyleContractKind = SEALED_NAME_SET.has(name)
      ? 'sealed'
      : LAYOUT_ONLY_NAMES.has(name)
        ? 'layout-only'
        : 'open';

    results.push({
      name,
      layer,
      importPath,
      sourceFile: relativePath,
      styleContract,
      description,
      ...(resolved.inherited.length > 0 ? { inheritedProps: resolved.inherited.join(' & ') } : {}),
      props: resolved.props,
    });
  }
  return results;
}

function extractCvaVariants(sourceFile: ts.SourceFile): Record<string, string[]> {
  const variants: Record<string, string[]> = {};
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'cva' && node.arguments.length >= 2) {
      const configArg = node.arguments[1]!;
      if (ts.isObjectLiteralExpression(configArg)) {
        const variantsProp = configArg.properties.find(
          (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'variants',
        );
        if (variantsProp && ts.isObjectLiteralExpression(variantsProp.initializer)) {
          for (const groupProp of variantsProp.initializer.properties) {
            if (!ts.isPropertyAssignment(groupProp) || !ts.isObjectLiteralExpression(groupProp.initializer)) continue;
            const groupName = ts.isIdentifier(groupProp.name) || ts.isStringLiteralLike(groupProp.name) ? groupProp.name.text : '';
            if (!groupName) continue;
            const values = groupProp.initializer.properties
              .map((opt) => (ts.isPropertyAssignment(opt) && (ts.isIdentifier(opt.name) || ts.isStringLiteralLike(opt.name)) ? opt.name.text : null))
              .filter((v): v is string => v !== null);
            if (values.length > 0) variants[groupName] = values;
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return variants;
}

const UI_PRIMITIVE_NOTES: Readonly<Record<string, string>> = {
  button: '禁用 variant="secondary"（DESIGN.md §4.1）；控制页最小 size="sm"',
  table: '面板或侧栏内的紧凑只读对比表；页面级列表用 DataTableBlock',
  'time-series-canvas': 'uPlot Canvas 曲线；7 天等高密度历史曲线专用',
  chart: 'Recharts 封装；单图单单位、不做双 Y 轴',
  'composed-chart': '主系列 + 虚线对照系列组合图',
  sonner: '业务代码禁止直引 sonner；统一调用 @/lib/toast',
};

function extractUiPrimitives(root: string): UiPrimitiveEntry[] {
  const uiDir = resolve(root, 'apps/hvac-web/src/components/ui');
  const files = listFilesSorted(uiDir, (name) => name.endsWith('.tsx'));
  const entries: UiPrimitiveEntry[] = [];

  for (const filePath of files) {
    const source = readUtf8IfExists(filePath);
    if (!source) continue;
    const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const exportsSet = new Set<string>();

    for (const statement of sourceFile.statements) {
      const isExported = ts.canHaveModifiers(statement)
        && Boolean(ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
      if (isExported && (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name && /^[A-Z]/.test(statement.name.text)) {
        exportsSet.add(statement.name.text);
      } else if (isExported && ts.isVariableStatement(statement)) {
        for (const decl of statement.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && /^[A-Z]/.test(decl.name.text) && !/^DEFAULT_/.test(decl.name.text)) {
            exportsSet.add(decl.name.text);
          }
        }
      } else if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const el of statement.exportClause.elements) {
          const exportedName = el.name.text;
          if (/^[A-Z]/.test(exportedName) && !/^DEFAULT_/.test(exportedName)) {
            exportsSet.add(exportedName);
          }
        }
      }
    }

    const base = basename(filePath, '.tsx');
    const variants = extractCvaVariants(sourceFile);
    const note = UI_PRIMITIVE_NOTES[base];
    entries.push({
      importPath: `@/components/ui/${base}`,
      exports: [...exportsSet].sort(),
      variants,
      ...(note ? { note } : {}),
    });
  }
  return entries;
}

function parseMarkdownTableRows(section: string): string[][] {
  const rows: string[][] = [];
  for (const rawLine of section.split('\n')) {
    const line = rawLine.trim();
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length === 0 || cells.every((c) => /^:?-+:?$/.test(c))) continue;
    rows.push(cells);
  }
  return rows.slice(1);
}

const ARCHETYPE_COMPONENTS: Readonly<Record<string, readonly string[]>> = {
  态势总览: ['PageSkeleton', 'Panel', 'PanelHeader', 'PanelLink', 'StatusBadge', 'MetricValue'],
  运行监控: ['PageSkeleton', 'EquipmentSymbol', 'EquipmentTile', 'RangeBar', 'DataFreshness', 'Panel', 'FactTile'],
  分析: ['PageSkeleton', 'MetricTabsChartCard', 'HeatmapChartCard', 'DataTableBlock', 'Table', 'TimeSeriesCanvas'],
  工作队列: ['Main', 'PageHeader', 'Panel', 'DataTableBlock', 'StatusBadge', 'SeverityMark', 'Sheet'],
  配置: ['Main', 'PageHeader', 'Panel', 'PanelHeader', 'Field', 'DataTableBlock', 'ConfirmDiscardDialog'],
};

function extractPageArchitecture(root: string): DesignSystemIndex['pageArchitecture'] {
  const designMd = readUtf8IfExists(resolve(root, 'DESIGN.md')) ?? '';
  const section52Start = designMd.indexOf('### 5.2');
  const section53Start = designMd.indexOf('### 5.3');
  const section54Start = designMd.indexOf('### 5.4');

  const section52 = section52Start >= 0 && section53Start > section52Start ? designMd.slice(section52Start, section53Start) : '';
  const section53 = section53Start >= 0 && section54Start > section53Start ? designMd.slice(section53Start, section54Start) : '';

  const skeletonOrder: SkeletonLayerEntry[] = parseMarkdownTableRows(section52).map((cells) => ({
    layer: cells[0] ?? '',
    slot: cells[1] ?? '',
    rule: cells[2] ?? '',
  }));

  const archetypes: PageArchetypeEntry[] = parseMarkdownTableRows(section53).map((cells) => {
    const rawName = (cells[0] ?? '').replace(/\*\*/g, '').trim();
    return {
      name: rawName,
      question: cells[1] ?? '',
      skeletonHighlights: cells[2] ?? '',
      pages: cells[3] ?? '',
      recommendedComponents: ARCHETYPE_COMPONENTS[rawName] ?? [],
    };
  });

  return {
    skeletonOrder,
    archetypes,
    aiWorkflow: [
      '1. 先定问题与原型：从本索引第 1 节选定页面原型（态势总览 / 运行监控 / 分析 / 工作队列 / 配置）并核对 DESIGN.md §5.1 四个前置问题。',
      '2. 再搭骨架：优先使用 PageSkeleton（或 Main + PageHeader + Panel + DataTableBlock），固定 6 层顺序，严禁自造 KPI 卡或套娃边框。',
      '3. 最后填零件与令牌：按第 3–4 节精确导入符号与受控 Props；密封组件禁止传 className，字号/颜色/圆角全部走第 2 节语义令牌。',
    ],
    escalationLadder: [
      'L1 复用现有组件与语义 Props（如 StateCard.fill、PanelHeader.wrap、EquipmentSymbol.layout）。',
      'L2 在 global.css 调整或扩展语义 CSS 变量（需通过对比度单测与 design:index:generate）。',
      'L3 确属多页通用的交互需求，给 blocks/ 或 components/hvac/ 补充受控语义变体而非开放 className。',
      'L4 单页强定制视图（如冷站拓扑画布），在 features/<域>/components/ 抽取独立域组件，不扭曲公共区块。',
    ],
  };
}

export function buildDesignSystemIndex(rawRoot = defaultRoot): DesignSystemIndex {
  const root = resolve(rawRoot);
  const tokens = extractTokens(root);

  const componentFiles = [
    ...listFilesSorted(resolve(root, 'apps/hvac-web/src/components/hvac'), (n) => n.endsWith('.tsx')),
    ...listFilesSorted(resolve(root, 'apps/hvac-web/src/blocks'), (n) => n.endsWith('.tsx')),
    resolve(root, 'apps/hvac-web/src/components/layout/Main.tsx'),
    resolve(root, 'apps/hvac-web/src/components/severity-mark.tsx'),
    resolve(root, 'apps/hvac-web/src/components/status-badge.tsx'),
    resolve(root, 'apps/hvac-web/src/components/info-tip.tsx'),
    resolve(root, 'apps/hvac-web/src/components/confirm-discard-dialog.tsx'),
    resolve(root, 'apps/hvac-web/src/components/metric-tabs-chart-card.tsx'),
    resolve(root, 'apps/hvac-web/src/components/heatmap-chart-card.tsx'),
    resolve(root, 'apps/hvac-web/src/components/data-table/data-table.tsx'),
  ];

  const sharedComponents = componentFiles.flatMap((filePath) => extractComponentsFromFile(root, filePath));
  const uiPrimitives = extractUiPrimitives(root);
  const pageArchitecture = extractPageArchitecture(root);

  return {
    schemaVersion: 1,
    tokens,
    sharedComponents,
    uiPrimitives,
    pageArchitecture,
  };
}

function formatPropSummary(entry: SharedComponentEntry): string {
  const propItems = entry.props.map((p) => {
    const opt = p.required ? '' : '?';
    const compactType = p.type.length > 42 ? `${p.type.slice(0, 39)}...` : p.type;
    return `${p.name}${opt}: ${compactType}`;
  });
  if (entry.inheritedProps) {
    propItems.push(`...${entry.inheritedProps}`);
  }
  return propItems.length > 0 ? propItems.join('; ') : '—';
}

function escapeMdCell(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function renderDesignSystemIndexMarkdown(index: DesignSystemIndex): string {
  const lines: string[] = [
    '<!-- Generated by scripts/generate-design-system-index.ts; do not edit manually. -->',
    '# HVAC Web 设计系统 AI 索引',
    '',
    '> 单一事实来源：自动提取自 `global.css`、`src/blocks/`、`src/components/hvac/`、`src/components/ui/` 与 `DESIGN.md §5`。完整类型细节见 `apps/hvac-web/design-system-index.json`。',
    '',
    '## 1. AI 建造三步流与定制升级阶梯',
    '',
    ...index.pageArchitecture.aiWorkflow.map((step) => `- ${step}`),
    '',
    '**定制升级阶梯（优先走低层级，越往上越显式）：**',
    ...index.pageArchitecture.escalationLadder.map((step) => `- ${step}`),
    '',
    '## 2. 页面骨架与 5 种原型',
    '',
    '**6 层固定顺序（`PageSkeleton`，缺项省略）：** `header`（页头 `display`）→ `status`（可选状态行）→ `metrics`（3–6 项大数字，前 4 用 `metric-lg`）→ `main`（主视图 + 可选 `352px aside`）→ `breakdown`（构成）→ `detail`（明细）。',
    '',
    '| 原型 | 回答的问题 | 骨架要点 | 适用页面 | 推荐组件 |',
    '|---|---|---|---|---|',
    ...index.pageArchitecture.archetypes.map((a) => `| **${escapeMdCell(a.name)}** | ${escapeMdCell(a.question)} | ${escapeMdCell(a.skeletonHighlights)} | ${escapeMdCell(a.pages)} | ${a.recommendedComponents.map((c) => `\`${c}\``).join(' ')} |`),
    '',
    '## 3. 设计令牌速查（禁止在 features/routes 中回退成硬编码色或散装任意值）',
    '',
    '### 3.1 字号、圆角与容器宽度',
    '',
    '| 类型 | Tailwind 类名 | 值 / 行高 / 字距 | 用途说明 |',
    '|---|---|---|---|',
    ...index.tokens.typography.map((t) => {
      const dims = [t.fontSize, t.lineHeight, t.letterSpacing].filter(Boolean).join(' / ');
      return `| 字号 | \`${t.className}\` | \`${dims}\` | ${escapeMdCell(t.note ?? '—')} |`;
    }),
    ...index.tokens.radii.map((r) => `| 圆角 | \`${r.className}\` | \`${r.value}\` | 令牌 \`${r.token}\` |`),
    ...index.tokens.containers.map((c) => `| 宽度 | \`${c.className}\` | \`${c.value}\` | 令牌 \`${c.token}\` |`),
    ...index.tokens.elevations.map((e) => `| 阴影 | \`${e.className}\` | \`${e.value}\` | 令牌 \`${e.token}\` |`),
    '',
    `- 布局 CSS 变量：${Object.entries(index.tokens.layoutVars).map(([k, v]) => `\`${k}: ${v}\``).join('、') || '—'}`,
    '',
    '### 3.2 语义色令牌（浅色 / 深色自动切换）',
    '',
    '| 分组 | 类名 / 变量 | 浅色 | 深色 | 用途 |',
    '|---|---|---|---|---|',
    ...index.tokens.colors.map((c) => `| ${escapeMdCell(c.group)} | \`${c.name}\` | \`${c.light ?? '—'}\` | \`${c.dark ?? '—'}\` | ${escapeMdCell(c.role)} |`),
    '',
    '### 3.3 常见旧任意值 → 语义令牌替代',
    '',
    '| 旧写法（棘轮拦截） | 改用语义令牌 | 适用场景 |',
    '|---|---|---|',
    ...index.tokens.arbitraryReplacements.map((r) => `| \`${escapeMdCell(r.legacy)}\` | \`${escapeMdCell(r.semantic)}\` | ${escapeMdCell(r.scope)} |`),
    '',
    '## 4. 共享区块与业务组件清单',
    '',
    '> 契约说明：`sealed` = 类型与 AST 双重禁止 `className`；`layout-only` = 仅外层网格/宽度布局；`open` = 允许补充样式类。',
    '',
    '| 组件 | 导入路径 | 契约 | Props 签名 | 用途 |',
    '|---|---|---|---|---|',
    ...index.sharedComponents.map((c) => `| \`${c.name}\` | \`${c.importPath}\` | \`${c.styleContract}\` | \`${escapeMdCell(formatPropSummary(c))}\` | ${escapeMdCell(c.description || '—')} |`),
    '',
    '## 5. 基础 UI 原语（`@/components/ui/*`）',
    '',
    '| 导入路径 | 导出组件 | Variants / 规则提示 |',
    '|---|---|---|',
    ...index.uiPrimitives.map((u) => {
      const variantText = Object.entries(u.variants)
        .map(([k, vals]) => `${k}: ${vals.join(' | ')}`)
        .join('；');
      const info = [variantText, u.note].filter(Boolean).join('；') || '—';
      return `| \`${u.importPath}\` | ${u.exports.map((e) => `\`${e}\``).join(', ')} | ${escapeMdCell(info)} |`;
    }),
    '',
  ];
  return `${lines.join('\n')}`;
}

export function validateDesignSystemIndexFreshness(root: string, errors: string[]): void {
  const globalCssPath = resolve(root, 'apps/hvac-web/src/global.css');
  if (!existsSync(globalCssPath)) return;

  const index = buildDesignSystemIndex(root);
  const expectedJson = `${JSON.stringify(index, null, 2)}\n`;
  const expectedMd = renderDesignSystemIndexMarkdown(index);

  for (const [relPath, expected] of [
    [JSON_INDEX_REL, expectedJson],
    [MD_INDEX_REL, expectedMd],
  ] as const) {
    const absPath = resolve(root, relPath);
    const actual = readUtf8IfExists(absPath);
    if (actual === null) {
      errors.push(`${relPath} is missing; run \`npm run design:index:generate\` to create it`);
    } else if (actual !== expected) {
      errors.push(`${relPath} is stale; run \`npm run design:index:generate\` to sync it with CSS tokens and component sources`);
    }
  }
}

function main(): void {
  const isCheck = process.argv.includes('--check');
  const rootArg = process.argv.slice(2).find((arg) => arg.startsWith('--root='));
  const root = rootArg ? resolve(rootArg.slice('--root='.length)) : defaultRoot;

  if (isCheck) {
    const errors: string[] = [];
    validateDesignSystemIndexFreshness(root, errors);
    if (errors.length > 0) {
      for (const err of errors) console.error(`- ${err}`);
      process.exitCode = 1;
      return;
    }
    console.log('Design system index matches tokens, components and DESIGN.md.');
    return;
  }

  const index = buildDesignSystemIndex(root);
  const jsonContent = `${JSON.stringify(index, null, 2)}\n`;
  const mdContent = renderDesignSystemIndexMarkdown(index);
  writeFileSync(resolve(root, JSON_INDEX_REL), jsonContent, 'utf8');
  writeFileSync(resolve(root, MD_INDEX_REL), mdContent, 'utf8');
  console.log(
    `Generated design system index: ${index.tokens.typography.length} typography tokens, ${index.tokens.colors.length} color tokens, ${index.sharedComponents.length} shared components, ${index.uiPrimitives.length} UI primitives.`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  main();
}
