import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildDesignSystemIndex, renderDesignSystemIndexMarkdown } from './generate-design-system-index.ts';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

test('design system index is deterministic and captures tokens, sealed blocks and HVAC components', () => {
  const first = buildDesignSystemIndex(repoRoot);
  const second = buildDesignSystemIndex(repoRoot);
  assert.deepEqual(first, second);

  const firstJson = JSON.stringify(first, null, 2);
  const secondJson = JSON.stringify(second, null, 2);
  assert.equal(firstJson, secondJson);

  const typographyClasses = new Set(first.tokens.typography.map((entry) => entry.className));
  for (const required of ['text-micro', 'text-xs', 'text-sm', 'text-title', 'text-metric-md', 'text-metric-lg', 'text-display']) {
    assert.ok(typographyClasses.has(required), `missing typography token ${required}`);
  }

  const containerClasses = new Set(first.tokens.containers.map((entry) => entry.className));
  for (const required of ['max-w-aside', 'max-w-dialog-sm', 'max-w-sheet', 'max-w-dialog', 'max-w-sheet-wide']) {
    assert.ok(containerClasses.has(required), `missing container token ${required}`);
  }
  assert.equal(first.tokens.layoutVars['--aside-width'], '352px');

  const componentMap = new Map(first.sharedComponents.map((entry) => [entry.name, entry]));
  for (const hvacComponent of ['PageSkeleton', 'DataFreshness', 'RangeBar', 'StatusTracker', 'EquipmentTile', 'EquipmentSymbol']) {
    const entry = componentMap.get(hvacComponent);
    assert.ok(entry, `missing HVAC component ${hvacComponent}`);
    assert.equal(entry.styleContract, 'sealed', `${hvacComponent} must be marked sealed`);
  }

  for (const sealedBlock of ['PageHeader', 'PageMeta', 'PanelHeader', 'PanelLink', 'PanelCount', 'StateCard', 'DataTableBlock', 'FactTile', 'MetricValue']) {
    const entry = componentMap.get(sealedBlock);
    assert.ok(entry, `missing shared block ${sealedBlock}`);
    assert.equal(entry.styleContract, 'sealed', `${sealedBlock} must be marked sealed`);
  }

  assert.equal(componentMap.get('Panel')?.styleContract, 'layout-only');
  assert.equal(componentMap.get('Main')?.styleContract, 'layout-only');

  const stateCardProps = new Map(componentMap.get('StateCard')?.props.map((prop) => [prop.name, prop]));
  assert.ok(stateCardProps.has('fill'), 'StateCard index must include semantic fill prop');
  const panelHeaderProps = new Map(componentMap.get('PanelHeader')?.props.map((prop) => [prop.name, prop]));
  assert.ok(panelHeaderProps.has('wrap'), 'PanelHeader index must include semantic wrap prop');

  const buttonPrimitive = first.uiPrimitives.find((entry) => entry.importPath === '@/components/ui/button');
  assert.ok(buttonPrimitive, 'missing @/components/ui/button primitive');
  assert.ok(buttonPrimitive.variants.variant?.includes('default'));
  assert.ok(buttonPrimitive.variants.size?.includes('sm'));
  assert.ok(buttonPrimitive.note?.includes('variant="secondary"'));

  const md = renderDesignSystemIndexMarkdown(first);
  const lineCount = md.split('\n').length;
  assert.ok(lineCount > 100 && lineCount < 500, `markdown index should stay within single-read budget (<500 lines), got ${lineCount}`);
  const byteLength = Buffer.byteLength(md, 'utf8');
  assert.ok(byteLength < 24 * 1024, `markdown index should stay well under the 28 KB single-read budget, got ${byteLength} bytes`);

  const diskJson = readFileSync(resolve(repoRoot, 'apps/hvac-web/design-system-index.json'), 'utf8').replaceAll('\r\n', '\n');
  const diskMd = readFileSync(resolve(repoRoot, 'docs/architecture/web-design-system-index.md'), 'utf8').replaceAll('\r\n', '\n');
  assert.equal(diskJson, `${firstJson}\n`);
  assert.equal(diskMd, md);
});

test('components recommended by DESIGN.md §5.3 archetypes exist in the index or as UI primitives', () => {
  const designMd = readFileSync(resolve(repoRoot, 'DESIGN.md'), 'utf8').replaceAll('\r\n', '\n');
  const start = designMd.indexOf('### 5.3');
  const end = designMd.indexOf('### 5.4');
  assert.ok(start >= 0 && end > start, 'DESIGN.md must keep §5.3 before §5.4');
  const archetypeRows = designMd.slice(start, end).split('\n').filter((line) => line.startsWith('| **'));
  assert.equal(archetypeRows.length, 5, 'DESIGN.md §5.3 lists five archetypes');

  const indexed = new Set(buildDesignSystemIndex(repoRoot).sharedComponents.map((entry) => entry.name));
  const uiDir = resolve(repoRoot, 'apps/hvac-web/src/components/ui');
  const uiSource = readdirSync(uiDir)
    .filter((name) => name.endsWith('.tsx'))
    .map((name) => readFileSync(join(uiDir, name), 'utf8'))
    .join('\n');
  for (const row of archetypeRows) {
    const cells = row.split('|').slice(1, -1);
    const recommended = [...(cells[4] ?? '').matchAll(/`([A-Z][A-Za-z]+)`/g)].map((match) => match[1]!);
    assert.ok(recommended.length > 0, `archetype row has no recommended components: ${row}`);
    for (const name of recommended) {
      const exportedFromUi = new RegExp(`export\\s+(?:function|const)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b`).test(uiSource);
      assert.ok(indexed.has(name) || exportedFromUi, `DESIGN.md §5.3 recommends ${name}, which no shared component or UI primitive exports`);
    }
  }
});

test('plain exports added to a components/ui module do not change the index', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'hvac-design-index-'));
  try {
    mkdirSync(join(sandbox, 'apps/hvac-web/src/components/ui'), { recursive: true });
    writeFileSync(join(sandbox, 'apps/hvac-web/src/global.css'), '@theme inline {\n  --text-micro: 11px;\n}\n:root {\n  --background: #fff;\n}\n');
    const chartPath = join(sandbox, 'apps/hvac-web/src/components/ui/chart.tsx');
    writeFileSync(chartPath, 'export function ChartContainer() { return null; }\n');
    writeFileSync(join(sandbox, 'apps/hvac-web/src/components/ui/plain.tsx'), 'export function Plain() { return null; }\n');

    const before = buildDesignSystemIndex(sandbox);
    assert.deepEqual(before.uiPrimitives.map((entry) => entry.importPath), ['@/components/ui/chart'], 'modules without a note or cva variants stay out of the index');

    writeFileSync(chartPath, 'export const HORIZONTAL_GRID = { vertical: false };\nexport function ChartContainer() { return null; }\nexport function ChartLegend() { return null; }\n');
    assert.equal(renderDesignSystemIndexMarkdown(buildDesignSystemIndex(sandbox)), renderDesignSystemIndexMarkdown(before));
    assert.deepEqual(buildDesignSystemIndex(sandbox), before);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
