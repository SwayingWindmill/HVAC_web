import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildDesignSystemIndex, renderDesignSystemIndexMarkdown } from './generate-design-system-index.ts';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

test('design system index is deterministic and captures tokens, sealed blocks, HVAC components and archetypes', () => {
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

  assert.equal(first.pageArchitecture.archetypes.length, 5);
  assert.ok(first.pageArchitecture.skeletonOrder.length >= 6);

  const md = renderDesignSystemIndexMarkdown(first);
  const lineCount = md.split('\n').length;
  assert.ok(lineCount > 100 && lineCount < 500, `markdown index should stay within single-read budget (<500 lines), got ${lineCount}`);

  const diskJson = readFileSync(resolve(repoRoot, 'apps/hvac-web/design-system-index.json'), 'utf8').replaceAll('\r\n', '\n');
  const diskMd = readFileSync(resolve(repoRoot, 'docs/architecture/web-design-system-index.md'), 'utf8').replaceAll('\r\n', '\n');
  assert.equal(diskJson, `${firstJson}\n`);
  assert.equal(diskMd, md);
});
