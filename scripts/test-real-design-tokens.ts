import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { contrastGrade, contrastRatio, surfaceOf, tinted, TOKEN_GROUPS } from '../apps/hvac-web/src/features/system/design-system/design-tokens.ts';
import { isOneOf, isPlainRecord } from '../apps/hvac-web/src/lib/typed.ts';
import { cn, PROJECT_FONT_SIZES } from '../apps/hvac-web/src/lib/utils.ts';
import { validateDesignSystem } from './check-design-system.ts';
import { validateDesignSystemIndexFreshness } from './generate-design-system-index.ts';
import {
  validateArbitraryStyleRatchet,
  validateNoRawPaletteColors,
  validateSealedDesignComponents,
} from './lib/design-system-style-contracts.ts';

test('contrast follows WCAG: black on white is 21:1, a colour on itself 1:1', () => {
  assert.equal(contrastRatio('#000000', '#ffffff'), 21);
  assert.equal(contrastRatio('#fff', '#ffffff'), 1);
  assert.ok(Math.abs(contrastRatio('#767676', '#ffffff') - 4.54) < 0.01);
});

test('text needs 4.5:1 (7:1 for AAA); a mark has one level, 3:1; a divider none', () => {
  assert.equal(contrastGrade(4.6, 'text'), 'AA');
  assert.equal(contrastGrade(4.4, 'text'), '不足');
  assert.equal(contrastGrade(7.2, 'text'), 'AAA');
  assert.equal(contrastGrade(3.1, 'graphic'), '达标');
  assert.equal(contrastGrade(12, 'graphic'), '达标');
  assert.equal(contrastGrade(1.2, 'decorative'), '不要求');
});

test('a status label is read on a tint of its own colour', () => {
  assert.equal(tinted('#000000', '#ffffff', 0.1), '#e6e6e6');
  const plain = contrastRatio('#a15c0c', '#ffffff');
  const onTint = contrastRatio('#a15c0c', surfaceOf({ tint: 0.1 }, '#a15c0c', '#ffffff'));
  assert.ok(onTint < plain);
});

// The page reads the theme the browser applies; this guards both light and dark themes as shipped.
test('every light- and dark-theme pairing the design system lists meets its level', () => {
  const css = readFileSync(new URL('../apps/hvac-web/src/global.css', import.meta.url), 'utf8');
  const lightBlock = css.slice(css.indexOf(':root {'), css.indexOf(':root[data-theme="light"] {'));
  const darkBlock = css.slice(css.indexOf('.dark {'));
  for (const [themeName, block] of [['light', lightBlock], ['dark', darkBlock]] as const) {
    const value = (name: string): string | undefined => block.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{3,6});`, 'i'))?.[1];
    for (const group of TOKEN_GROUPS) {
      for (const token of group.tokens) {
        const fg = value(token.name);
        const bg = value(token.against);
        assert.ok(fg && bg, `${themeName}: missing color token for ${token.name} on ${token.against}`);
        const ratio = contrastRatio(fg, surfaceOf(token, fg, bg));
        assert.notEqual(contrastGrade(ratio, token.use), '不足', `${themeName}: ${token.name} on ${token.against} is ${ratio.toFixed(2)}:1`);
      }
    }
  }
  assert.equal(contrastGrade(contrastRatio('#ffffff', '#e5484d'), 'text'), '不足');
  assert.equal(contrastGrade(contrastRatio('#ffffff', '#d9383a'), 'text'), 'AA');
});

test('typed narrowing helpers narrow plain records and literal tuples without casts', () => {
  assert.equal(isPlainRecord({ ok: true }), true);
  assert.equal(isPlainRecord(null), false);
  assert.equal(isPlainRecord(['a']), false);
  assert.equal(isPlainRecord('str'), false);

  const views = ['trend', 'tou', 'detail'] as const;
  assert.equal(isOneOf(views, 'tou'), true);
  assert.equal(isOneOf(views, 'other'), false);
  assert.equal(isOneOf(views, 123), false);
});

test('design system check passes on the repository and rejects violations across AST, copy, and routeTree', async () => {
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  assert.deepEqual((await validateDesignSystem(repoRoot)).errors, []);

  const sandbox = mkdtempSync(join(tmpdir(), 'hvac-ds-check-'));
  try {
    for (const rel of [
      'apps/hvac-web/components.json',
      'apps/hvac-web/src/styles/shadcn-tailwind.css',
      'scripts/shadcn-cli.ts',
      'scripts/web-as-cast-baseline.json',
      'scripts/web-file-lines-baseline.json',
    ]) {
      cpSync(join(repoRoot, rel), join(sandbox, rel));
    }
    writeFileSync(join(sandbox, 'apps/hvac-web/index.html'), '<!doctype html><html lang="zh-CN"><head></head><body></body></html>\n');
    writeFileSync(join(sandbox, 'apps/hvac-web/src/global.css'), '@import "./styles/shadcn-tailwind.css";\n:root { --background: #fff; }\n.dark { --background: #000; }\n');
    mkdirSync(join(sandbox, 'apps/hvac-web/src/features/demo'), { recursive: true });
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/BadInput.tsx'),
      `export const BadInput = ({ submit }: { submit: () => void }) => (\n  <Input onKeyDown={(event) => { if (event.key === 'Enter') submit(); }} />\n);\n`,
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/BadFactTile.tsx'),
      `export const BadFactTile = () => (\n  <FactTile label="累计节电" className="col-span-2">12 kWh</FactTile>\n);\n`,
    );
    mkdirSync(join(sandbox, 'apps/hvac-web/src/components/ui'), { recursive: true });
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/components/ui/AllowedClient.tsx'),
      `"use client";\nexport const AllowedClient = () => <div />;\n`,
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/components/ui/AllowedTransition.tsx'),
      `export const AllowedTransition = () => <div className="transition-all motion-safe:animate-pulse" />;\n`,
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/components/ui/BadUiMotion.tsx'),
      `export const BadUiMotion = () => <div className="animate-pulse rounded-md" />;\n`,
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/BadClient.tsx'),
      `"use client";\nexport const BadClient = ({ active }: { active: boolean }) => (\n  <Button variant={active ? 'secondary' : 'outline'}>确定</Button>\n);\n`,
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/BadWave2Guardrails.tsx'),
      [
        'import { useEffect } from "react";',
        'export function BadWave2Guardrails() {',
        '  useEffect(() => { window.addEventListener("keydown", () => {}); });',
        '  return (',
        '    <div className="real-shell-error">',
        '      <button type="button" className="transition-all">切换</button>',
        '      <span className="animate-ping" />',
        '      <span className="animate-spin" />',
        '      <div className="h-[calc(100svh-262px)]" />',
        '      <span>--</span>',
        '      <span>{"上月 --"}</span>',
        '    </div>',
        '  );',
        '}',
      ].join('\n') + '\n',
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/GoodWave2Patterns.tsx'),
      [
        'import { useEffect } from "react";',
        'export function GoodWave2Patterns({ flag }: { flag: boolean }) {',
        '  useEffect(() => {}, []);',
        '  return (',
        '    <div data-testid="real-shell-site">',
        '      <div testId="real-shell-bootstrapping" />',
        '      <button type="button" className={flag ? "transition-colors motion-safe:animate-ping" : "animate-pulse motion-reduce:animate-none"}>',
        '        确定',
        '      </button>',
        '      <div className="h-[calc(100svh-var(--header-height)-32px)] text-[var(--chart-1)]" />',
        '      <span>—</span>',
        '      <span>{"---"}</span>',
        '      <span>{"--chart-1"}</span>',
        '    </div>',
        '  );',
        '}',
      ].join('\n') + '\n',
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/BadPatterns.tsx'),
      [
        'export function badPatterns(raw: string, obj: Record<string, unknown>) {',
        '  // eslint-disable-next-line no-console',
        '  console.log(raw);',
        '  // @ts-ignore',
        '  const copy = JSON.parse(JSON.stringify(obj));',
        '  console.error(copy);',
        '  const x = raw as unknown as number;',
        '  void fetch("/api/v1/health");',
        '  const ws = new WebSocket("wss://example.com");',
        '  return (',
        '    <div>',
        '      <Button variant="secondary">认领</Button>',
        '      <span>分表计收</span>',
        '      <span>平台账号 整栋总电表 返回执行结果</span>',
        '      <span>{`${raw}均`} {`没有${raw}的工单`} 本期间 Registry 服务</span>',
        '      <Button variant={raw === "secondary" ? "outline" : "ghost"}>切换</Button>',
        '      {String(x) + String(ws)}',
        '    </div>',
        '  );',
        '}',
      ].join('\n') + '\n',
    );
    writeFileSync(
      join(sandbox, 'scripts/web-as-cast-baseline.json'),
      JSON.stringify({ schemaVersion: 1, policy: 'web-non-const-as-cast-ratchet', maxNonConstAsCasts: 0 }),
    );
    writeFileSync(
      join(sandbox, 'scripts/web-arbitrary-style-baseline.json'),
      JSON.stringify({
        schemaVersion: 1,
        policy: 'web-arbitrary-style-token-ratchet',
        maxTotal: 4,
        legacyFileCaps: {
          'apps/hvac-web/src/features/control/ExcludedControl.tsx': 1,
          'apps/hvac-web/src/features/demo/BadOperatorCopy.tsx': 2,
          'apps/hvac-web/src/features/demo/GoodOperatorCopy.tsx': 1,
        },
      }),
    );
    writeFileSync(
      join(sandbox, 'scripts/web-file-lines-baseline.json'),
      JSON.stringify({
        schemaVersion: 1,
        policy: 'web-file-lines-ratchet',
        maxLinesPerFile: 20,
        legacyFileCaps: {
          'apps/hvac-web/src/features/demo/TooLongLegacy.tsx': 22,
          'apps/hvac-web/src/features/demo/ShrunkLegacy.tsx': 25,
          'apps/hvac-web/src/features/demo/MissingLegacy.tsx': 25,
        },
      }),
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/TooLongNew.tsx'),
      Array.from({ length: 22 }, (_, i) => `export const n${i} = ${i};`).join('\n') + '\n',
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/TooLongLegacy.tsx'),
      Array.from({ length: 24 }, (_, i) => `export const l${i} = ${i};`).join('\n') + '\n',
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/ShrunkLegacy.tsx'),
      'export const shrunk = 1;\n',
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/BadNuqs.tsx'),
      `import { parseAsString } from 'nuqs';\nexport const badQuery = parseAsString;\n`,
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/BadDnd.tsx'),
      `import { DndContext } from '@dnd-kit/core';\nexport const badDnd = DndContext;\n`,
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/BadCopyTokens.tsx'),
      `export const badCopy = () => <span>小时桶 没确认 Σ 拆解</span>;\n`,
    );
    writeFileSync(
      join(sandbox, 'package.json'),
      JSON.stringify({ dependencies: { '@dnd-kit/core': '^6.0.0', nuqs: '^2.0.0' } }),
    );
    mkdirSync(join(sandbox, 'apps/hvac-web/src/lib'), { recursive: true });
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/lib/parsers.ts'),
      `import { createParser } from 'nuqs/server';\nexport const allowedParser = createParser;\n`,
    );
    mkdirSync(join(sandbox, 'apps/hvac-web/src/routes'), { recursive: true });
    writeFileSync(join(sandbox, 'apps/hvac-web/src/routes/__root.tsx'), 'import { createRootRoute } from "@tanstack/react-router";\nexport const Route = createRootRoute({});\n');
    writeFileSync(join(sandbox, 'apps/hvac-web/src/routes/index.tsx'), 'import { createFileRoute } from "@tanstack/react-router";\nexport const Route = createFileRoute("/")({});\n');
    writeFileSync(join(sandbox, 'apps/hvac-web/src/routes/_app._site.devices.$deviceId.tsx'), 'export const Route = {};\n');
    writeFileSync(join(sandbox, 'apps/hvac-web/src/routeTree.gen.ts'), '// stale route tree\n');
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/BadSonner.tsx'),
      `import { toast } from 'sonner';\nexport const badToast = () => toast.success('ok');\n`,
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/CycleA.ts'),
      `import { b } from './CycleB';\nexport const a = b;\n`,
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/CycleB.ts'),
      `import { a } from './CycleA';\nexport const b = a;\n`,
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/BadLayerFeature.ts'),
      `import { Route } from '@/routes/index';\nexport const leakedRoute = Route;\n`,
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/BadFeatureCast.ts'),
      `export const badCast = (v: unknown) => (v as string).trim();\n`,
    );
    mkdirSync(join(sandbox, 'apps/hvac-web/src/api'), { recursive: true });
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/api/bad-client.ts'),
      `export const badFetch = () => fetch('/api/v1/health');\n`,
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/BadGatewayClient.ts'),
      `import { createPlatformGatewayClient } from '@/api/generated/platformGateway.gen';\nexport const badClient = createPlatformGatewayClient();\n`,
    );

    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/BadOperatorCopy.tsx'),
      [
        'export function BadOperatorCopy({ rule, open }: { rule: { pointCode: string; targetPointCodes: string[] }; open: boolean }) {',
        '  return (',
        '    <div>',
        '      <span className="text-[26px] font-bold">12</span>',
        '      <span className="lg:text-[34px]">34</span>',
        '      <span>{rule.pointCode}</span>',
        '      <span>{rule.targetPointCodes.join(", ")}</span>',
        '      <span>CHW_SUPPLY_TEMP_SP</span>',
        '      <span>0b3e4c1a-1234-4abc-9def-0123456789ab</span>',
        '      <span>{formatList(rule.targetPointCodes)}</span>',
        '      <AlertDialogTitle>离开会丢弃未保存内容</AlertDialogTitle>',
        '      <DialogTitle>确认删除节假日</DialogTitle>',
        '      <DialogTitle>{open ? "重置密码？" : "终止倍率版本"}</DialogTitle>',
        '      <ConfirmDiscardDialog title={open ? `删除「${rule.pointCode}」` : ""} />',
        '      <span>网关节能寻优 · 冷站主计量 · 整栋总表</span>',
        '      <DialogTitle><Icon />网关版本一键回退</DialogTitle>',
        '      <span className="text-display">99</span>',
        '    </div>',
        '  );',
        '}',
      ].join('\n') + '\n',
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/GoodOperatorCopy.tsx'),
      [
        'export function GoodOperatorCopy({ rule, title, open }: { rule: { id: string; name: string }; title: string; open: boolean }) {',
        '  return (',
        '    <div key={rule.id} data-rule={rule.id}>',
        '      <span className="text-2xl leading-[26px] size-[26px]">{rule.name}</span>',
        '      <DialogTitle>新增电表倍率版本</DialogTitle>',
        '      <DialogTitle>确认删除节假日？</DialogTitle>',
        '      <AlertDialogTitle>{title}</AlertDialogTitle>',
        '      <ConfirmDiscardDialog title={open ? `删除「${rule.name}」？` : ""} />',
        '      <span>冷冻泵输送系数 · 空调总电表</span>',
        '    </div>',
        '  );',
        '}',
      ].join('\n') + '\n',
    );
    mkdirSync(join(sandbox, 'apps/hvac-web/src/features/control'), { recursive: true });
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/control/BadControl.tsx'),
      'export const BadControl = ({ c }: { c: { pointCode: string } }) => <span className="text-[26px]">{c.pointCode}</span>;\n'
        + 'export const TinyButtons = () => <><Button size="xs">批准</Button><Button size="icon-xs" aria-label="刷新" /><Button size="sm">经过 ›</Button></>;\n',
    );
    mkdirSync(join(sandbox, 'apps/hvac-web/src/features/integrations'), { recursive: true });
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/integrations/RegisterCodes.tsx'),
      'export const RegisterCodes = ({ r }: { r: { pointCode: string } }) => <span>{r.pointCode}</span>;\n',
    );
    // The two layouts that shipped on the realtime and control pages and ended one column above the other.
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/control/BadLayout.tsx'),
      'export const Rail = () => <div className="grid items-start gap-4 @4xl/main:grid-cols-[minmax(0,1fr)_352px]" />;\n'
        + 'export const Flow = () => <div className="grid items-start @6xl/main:grid-cols-[minmax(0,1fr)_var(--aside-width)]" />;\n'
        + 'export const Units = () => <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))]" />;\n'
        + 'export const Cards = () => <div className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] grid-cols-[120px_minmax(0,1fr)]" />;\n',
    );
    mkdirSync(join(sandbox, 'apps/hvac-web/src/components/hvac'), { recursive: true });
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/components/hvac/page-skeleton.tsx'),
      'export const MainWithAside = () => <div className="grid @4xl/main:grid-cols-[minmax(0,1fr)_var(--aside-width)]" />;\n',
    );
    mkdirSync(join(sandbox, 'apps/hvac-web/src/blocks/page-header'), { recursive: true });
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/blocks/page-header/page-header.tsx'),
      'export const PageHeader = ({ title }: { title: string }) => <h1 className="text-[26px] font-bold">{title}</h1>;\n',
    );

    const { errors } = await validateDesignSystem(sandbox);
    assert.equal(errors.some((entry: string) => entry.includes('AllowedClient.tsx')), false);
    assert.equal(errors.some((entry: string) => entry.includes('AllowedTransition.tsx')), false);
    assert.equal(errors.some((entry: string) => entry.includes('GoodWave2Patterns.tsx')), false);
    assert.ok(errors.some((entry: string) => entry.includes('apps/hvac-web/src/lib/parsers.ts:1 avoid `nuqs`')));
    assert.ok(errors.some((entry: string) => entry.includes('BadNuqs.tsx:1 avoid `nuqs`')));
    assert.ok(errors.some((entry: string) => entry.includes('BadDnd.tsx:1 avoid `@dnd-kit`')));
    assert.ok(errors.some((entry: string) => entry.includes('BadCopyTokens.tsx:1 UI copy uses deprecated term "小时桶"')));
    assert.ok(errors.some((entry: string) => entry.includes('BadCopyTokens.tsx:1 UI copy uses deprecated term "没确认"')));
    assert.ok(errors.some((entry: string) => entry.includes('BadCopyTokens.tsx:1 UI copy uses deprecated term "Σ"')));
    assert.ok(errors.some((entry: string) => entry.includes('BadCopyTokens.tsx:1 UI copy uses deprecated term "拆解"')));
    assert.ok(errors.some((entry: string) => entry.includes('apps/hvac-web/src/routes/_app._site.devices.$deviceId.tsx introduces a dynamic detail route')));
    assert.ok(errors.some((entry: string) => entry.includes('package.json: forbidden dependency `@dnd-kit/core`')));
    assert.ok(errors.some((entry: string) => entry.includes('package.json: forbidden dependency `nuqs`')));
    assert.ok(errors.some((entry: string) => entry.includes('BadSonner.tsx:1 avoid importing `sonner` directly')));
    assert.ok(errors.some((entry: string) => entry.includes('Web circular dependency detected:')));
    assert.ok(errors.some((entry: string) => entry.includes('features/demo/BadLayerFeature.ts:1 (feature layer) must not import from routes/index.tsx')));
    assert.ok(errors.some((entry: string) => entry.includes('TooLongNew.tsx has 22 lines (limit 20)')));
    assert.ok(errors.some((entry: string) => entry.includes('TooLongLegacy.tsx grew from 22 to 24 lines')));
    assert.ok(errors.some((entry: string) => entry.includes('stale entry for apps/hvac-web/src/features/demo/ShrunkLegacy.tsx (1 <= 20)')));
    assert.ok(errors.some((entry: string) => entry.includes('stale entry for missing/exempt file apps/hvac-web/src/features/demo/MissingLegacy.tsx')));
    assert.ok(errors.some((entry: string) => entry.includes('BadUiMotion.tsx:1 infinite animation `animate-pulse` must respect prefers-reduced-motion')));
    assert.ok(errors.some((entry: string) => entry.includes('BadWave2Guardrails.tsx:3 useEffect() must specify an explicit dependency array')));
    assert.ok(errors.some((entry: string) => entry.includes('BadWave2Guardrails.tsx:5 avoid dead legacy CSS class `real-shell-*`')));
    assert.ok(errors.some((entry: string) => entry.includes('BadWave2Guardrails.tsx:6 avoid `transition-all`')));
    assert.ok(errors.some((entry: string) => entry.includes('BadWave2Guardrails.tsx:7 infinite animation `animate-ping` must respect prefers-reduced-motion')));
    assert.ok(errors.some((entry: string) => entry.includes('BadWave2Guardrails.tsx:8 infinite animation `animate-spin` must respect prefers-reduced-motion')));
    assert.ok(errors.some((entry: string) => entry.includes('BadWave2Guardrails.tsx:9 avoid hardcoded viewport height subtraction `calc(100svh-262px)`')));
    assert.ok(errors.some((entry: string) => entry.includes('BadWave2Guardrails.tsx:10 UI placeholder uses ASCII `--`')));
    assert.ok(errors.some((entry: string) => entry.includes('BadWave2Guardrails.tsx:11 UI placeholder uses ASCII `--`')));
    assert.ok(errors.some((entry: string) => entry.includes('BadClient.tsx:1 avoid Next.js "use client" directives')));
    assert.ok(errors.some((entry: string) => entry.includes('BadClient.tsx:3 avoid <Button variant="secondary">')));
    assert.ok(errors.some((entry: string) => entry.includes('BadInput.tsx:2 text input Enter onKeyDown must guard IME composition')));
    assert.ok(errors.some((entry: string) => entry.includes('BadFactTile.tsx:2 FactTile does not accept className; pass valueClassName')));
    assert.ok(errors.some((entry: string) => entry.includes('apps/hvac-web/index.html must declare <meta name="color-scheme"')));
    assert.ok(errors.some((entry: string) => entry.includes('apps/hvac-web/index.html <head> must include the pre-paint hvac-theme-mode bootstrap script toggling the dark class to prevent theme FOUC')));
    assert.ok(errors.some((entry: string) => entry.includes(':root must declare color-scheme: light dark;')));
    assert.ok(errors.some((entry: string) => entry.includes(':root[data-theme="light"] must declare color-scheme: light;')));
    assert.ok(errors.some((entry: string) => entry.includes('.dark must declare color-scheme: dark;')));
    assert.ok(errors.some((entry: string) => entry.includes('BadPatterns.tsx:2 avoid @ts-ignore, @ts-nocheck, and eslint-disable comments')));
    assert.ok(errors.some((entry: string) => entry.includes('BadPatterns.tsx:3 avoid console.log()')));
    assert.ok(errors.some((entry: string) => entry.includes('BadPatterns.tsx:4 avoid @ts-ignore, @ts-nocheck, and eslint-disable comments')));
    assert.ok(errors.some((entry: string) => entry.includes('BadPatterns.tsx:5 avoid JSON.parse(JSON.stringify(...))')));
    assert.equal(errors.some((entry: string) => entry.includes('BadPatterns.tsx:6')), false);
    assert.ok(errors.some((entry: string) => entry.includes('BadPatterns.tsx:7 avoid `as unknown as`')));
    assert.ok(errors.some((entry: string) => entry.includes('BadFeatureCast.ts:1 avoid non-const `as` type assertions in features/')));
    assert.ok(errors.some((entry: string) => entry.includes('BadPatterns.tsx:8 web modules must use gatewayRequest instead of raw fetch()')));
    assert.ok(errors.some((entry: string) => entry.includes('bad-client.ts:1 web modules must use gatewayRequest instead of raw fetch()')));
    assert.ok(errors.some((entry: string) => entry.includes('BadGatewayClient.ts:2 reuse platformGatewayClient from @/api/platform-client instead of calling createPlatformGatewayClient()')));
    assert.ok(errors.some((entry: string) => entry.includes('BadPatterns.tsx:9 feature/route modules must use src/platform/telemetry-live/ instead of new WebSocket()')));
    assert.ok(errors.some((entry: string) => entry.includes('BadPatterns.tsx:12 avoid <Button variant="secondary">')));
    assert.ok(errors.some((entry: string) => entry.includes('BadPatterns.tsx:12 UI copy uses deprecated term "认领"')));
    assert.ok(errors.some((entry: string) => entry.includes('BadPatterns.tsx:13 UI copy uses deprecated term "分表"')));
    assert.ok(errors.some((entry: string) => entry.includes('BadPatterns.tsx:13 UI copy uses deprecated term "计收"')));
    assert.ok(errors.some((entry: string) => entry.includes('BadPatterns.tsx:15 UI copy uses template concatenation "${...}均"')));
    assert.ok(errors.some((entry: string) => entry.includes('BadPatterns.tsx:15 UI copy uses template concatenation "没有${...}的工单"')));
    assert.ok(errors.some((entry: string) => entry.includes('BadPatterns.tsx:15 UI copy uses deprecated term "本期间"')));
    assert.ok(errors.some((entry: string) => entry.includes('BadPatterns.tsx:15 UI copy uses deprecated term "Registry "')));
    assert.equal(errors.some((entry: string) => entry.includes('BadPatterns.tsx:14')), false);
    assert.equal(errors.some((entry: string) => entry.includes('BadPatterns.tsx:16')), false);
    assert.ok(errors.some((entry: string) => entry.includes('apps/hvac-web/src non-const `as` casts grew from 0 to 3')));
    assert.ok(errors.some((entry: string) => entry.includes('apps/hvac-web/src/routeTree.gen.ts is stale')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:4 `text-[26px]` is the display size reserved for the page header title')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:5 `text-[34px]` is the display size reserved for the page header title')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:6 UI renders the internal identifier `pointCode`')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:7 UI renders the internal identifier `targetPointCodes`')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:8 UI text shows the internal code "CHW_SUPPLY_TEMP_SP"')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:9 UI text shows the internal code "0b3e4c1a-1234-4abc-9def-0123456789ab"')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:10 formatList() formats the internal identifier `targetPointCodes`')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:11 AlertDialogTitle "离开会丢弃未保存内容…" confirms an action and must be written as a question')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:12 DialogTitle "确认删除节假日…" confirms an action')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:13 DialogTitle "重置密码？…" confirms an action')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:14 ConfirmDiscardDialog title confirms an action')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:15 UI copy uses deprecated term "寻优"')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:15 UI copy uses deprecated term "冷站主计量"')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:15 UI copy uses deprecated term "总表"')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:16 DialogTitle "网关版本一键回退…" confirms an action')));
    assert.ok(errors.some((entry: string) => entry.includes('BadOperatorCopy.tsx:17 `text-display` is the display size reserved for the page header title')));
    assert.equal(errors.some((entry: string) => entry.includes('GoodOperatorCopy.tsx')), false);
    assert.ok(errors.some((entry: string) => entry.includes('features/control/BadControl.tsx:1 `text-[26px]` is the display size reserved for the page header title')));
    assert.ok(errors.some((entry: string) => entry.includes('features/control/BadControl.tsx:1 UI renders the internal identifier `pointCode`')));
    assert.ok(errors.some((entry: string) => entry.includes('features/control/BadControl.tsx:2 size="xs" is below the run-control control size')));
    assert.ok(errors.some((entry: string) => entry.includes('features/control/BadControl.tsx:2 size="icon-xs" is below the run-control control size')));
    assert.equal(errors.some((entry: string) => entry.includes('size="sm" is below')), false);
    assert.equal(errors.some((entry: string) => entry.includes('features/integrations/RegisterCodes.tsx')), false);
    assert.equal(errors.some((entry: string) => entry.includes('blocks/page-header/page-header.tsx')), false);
    assert.ok(errors.some((entry: string) => entry.includes('BadLayout.tsx:1 `grid-cols-[minmax(0,1fr)_352px]` hand-writes the main view + right column; use `MainWithAside`')));
    assert.ok(errors.some((entry: string) => entry.includes('BadLayout.tsx:2 `grid-cols-[minmax(0,1fr)_var(--aside-width)]` hand-writes the main view + right column')));
    assert.ok(errors.some((entry: string) => entry.includes('BadLayout.tsx:3 `grid-cols-[repeat(auto-fit,minmax(200px,1fr))]` stretches a lone item across the row')));
    assert.equal(errors.some((entry: string) => entry.includes('BadLayout.tsx:4')), false);
    assert.equal(errors.some((entry: string) => entry.includes('components/hvac/page-skeleton.tsx')), false);

    writeFileSync(
      join(sandbox, 'scripts/web-as-cast-baseline.json'),
      JSON.stringify({ schemaVersion: 1, policy: 'web-non-const-as-cast-ratchet', maxNonConstAsCasts: 5 }),
    );
    const { errors: slackErrors } = await validateDesignSystem(sandbox);
    assert.ok(slackErrors.some((entry: string) => entry.includes('non-const `as` casts dropped from 5 to 3; tighten scripts/web-as-cast-baseline.json')));
    assert.ok(slackErrors.some((entry: string) => entry.includes('docs/architecture/web-design-system-index.md is missing')));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('sealed visual contracts, palette guard, arbitrary style ratchet and index freshness catch regressions', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'hvac-style-contracts-'));
  try {
    mkdirSync(join(sandbox, 'apps/hvac-web/src/blocks/state'), { recursive: true });
    mkdirSync(join(sandbox, 'apps/hvac-web/src/components/ui'), { recursive: true });
    mkdirSync(join(sandbox, 'apps/hvac-web/src/features/demo'), { recursive: true });
    mkdirSync(join(sandbox, 'docs/architecture'), { recursive: true });
    mkdirSync(join(sandbox, 'scripts'), { recursive: true });

    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/global.css'),
      '@theme inline {\n  --text-micro: 11px;\n}\n:root {\n  --background: #fff;\n}\n.dark {\n  --background: #000;\n}\n',
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/blocks/state/state-card.tsx'),
      'export interface StateCardProps extends React.ComponentProps<"section"> { readonly title: string; }\nexport function StateCard({ title, className }: StateCardProps) { return <section className={className}>{title}</section>; }\n',
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/components/ui/metric-value.tsx'),
      'export function MetricValue({ value, className }: { value: number; className?: string }) { return <span className={className}>{value}</span>; }\n',
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/ContractViolations.tsx'),
      [
        "import { StateCard } from '@/blocks/state/state-card';",
        "import { MetricValue as SealedMetric } from '@/blocks/metric-card';",
        "import { MetricValue } from '@/components/ui/metric-value';",
        'export function ContractViolations() {',
        '  return (',
        '    <div className="text-blue-500 bg-[#123456] text-[11px] rounded-[10px]">',
        '      <StateCard title="空" className="p-4" />',
        '      <SealedMetric value="1" className="text-sm" />',
        '      <MetricValue value={1} className="text-sm" />',
        '      <span className="text-[var(--chart-1)] w-[320px] grid-cols-[minmax(0,1fr)_var(--aside-width)]" />',
        '    </div>',
        '  );',
        '}',
      ].join('\n') + '\n',
    );
    writeFileSync(
      join(sandbox, 'apps/hvac-web/src/features/demo/LegacyTokens.tsx'),
      'export const LegacyTokens = () => <span className="text-[11px]" />;\n',
    );
    writeFileSync(
      join(sandbox, 'scripts/web-arbitrary-style-baseline.json'),
      JSON.stringify({
        schemaVersion: 1,
        policy: 'web-arbitrary-style-token-ratchet',
        maxTotal: 1,
        legacyFileCaps: {
          'apps/hvac-web/src/features/demo/LegacyTokens.tsx': 3,
        },
      }),
    );
    writeFileSync(join(sandbox, 'docs/architecture/web-design-system-index.md'), '# stale\n');

    const contractErrors: string[] = [];
    await validateSealedDesignComponents(sandbox, contractErrors);
    await validateNoRawPaletteColors(sandbox, contractErrors);
    await validateArbitraryStyleRatchet(sandbox, contractErrors);
    validateDesignSystemIndexFreshness(sandbox, contractErrors);

    assert.ok(contractErrors.some((entry) => entry.includes('state-card.tsx:1 StateCardProps must omit \'className\'')));
    assert.ok(contractErrors.some((entry) => entry.includes('state-card.tsx:2 StateCard has a sealed visual contract and must not accept `className`')));
    assert.ok(contractErrors.some((entry) => entry.includes('ContractViolations.tsx:7 StateCard has a sealed visual contract and does not accept className')));
    assert.ok(contractErrors.some((entry) => entry.includes('ContractViolations.tsx:8 MetricValue has a sealed visual contract and does not accept className')));
    assert.equal(contractErrors.some((entry) => entry.includes('ContractViolations.tsx:9')), false, 'must not flag @/components/ui/metric-value');
    assert.ok(contractErrors.some((entry) => entry.includes('ContractViolations.tsx:6 avoid raw Tailwind palette class `text-blue-500`')));
    assert.ok(contractErrors.some((entry) => entry.includes('ContractViolations.tsx:6 avoid hardcoded colour class `bg-[#123456]`')));
    assert.equal(contractErrors.some((entry) => entry.includes('text-[var(--chart-1)]')), false);
    assert.ok(contractErrors.some((entry) => entry.includes('ContractViolations.tsx introduces 2 arbitrary Tailwind style token(s)')));
    assert.ok(contractErrors.some((entry) => entry.includes('LegacyTokens.tsx arbitrary Tailwind style tokens dropped from 3 to 1; tighten')));
    assert.ok(contractErrors.some((entry) => entry.includes('docs/architecture/web-design-system-index.md is stale')));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('cn keeps every project font size next to a text colour', () => {
  const css = readFileSync(fileURLToPath(new URL('../apps/hvac-web/src/global.css', import.meta.url)), 'utf8');
  const builtIn = new Set(['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl', '6xl', '7xl', '8xl', '9xl']);
  const declared = [...css.matchAll(/^\s*--text-([a-z0-9-]+):/gm)].map((match) => match[1]).filter((size) => !size.includes('--') && !builtIn.has(size));
  assert.deepEqual([...declared].sort(), [...PROJECT_FONT_SIZES].sort(), 'register new global.css --text-* sizes in PROJECT_FONT_SIZES');
  for (const size of declared) {
    assert.equal(cn(`font-semibold text-${size}`, 'text-foreground'), `font-semibold text-${size} text-foreground`);
    assert.equal(cn('text-xs', `text-${size}`), `text-${size}`);
  }
});
