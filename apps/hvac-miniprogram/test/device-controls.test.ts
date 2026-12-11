import assert from 'node:assert/strict';
import test from 'node:test';
import { controlCellsByDevice, presentUnitTiles, unlistedControlRows, withControls } from '../miniprogram/lib/device-controls.ts';
import type { SiteControlRowView, SiteControlViewModel } from '../miniprogram/lib/site-control.ts';

function row(overrides: Partial<SiteControlRowView> & Pick<SiteControlRowView, 'assetId' | 'primaryDeviceId'>): SiteControlRowView {
  return {
    name: overrides.primaryDeviceId,
    assetTypeLabel: '冷机',
    spaceLabel: '',
    dotTone: 'running',
    subtitle: '',
    hint: '',
    inlineSetting: null,
    sequenceAction: null,
    primaryAction: { label: '停机', kind: 'stop', pointId: `${overrides.assetId}:stop`, capability: 'STOP', disabled: false, disabledReason: '' },
    ...overrides,
  };
}

function view(groupBy: SiteControlViewModel['groupBy'], groups: SiteControlViewModel['groups']): SiteControlViewModel {
  return {
    totalTargets: groups.reduce((sum, group) => sum + group.rows.length, 0),
    layoutMode: 'grouped',
    authorityBar: { mode: 'REMOTE_AUTO', dotTone: 'running', label: '远程自动', leaseHint: '', canSwitchMode: true, maintenanceNote: '' },
    soloCards: [],
    groupBy,
    availableGroupBys: [],
    statusFilters: [],
    activeFilter: 'all',
    query: '',
    groups,
    emptyMessage: '',
  };
}

const chiller1 = row({ assetId: 'a-ch1', primaryDeviceId: 'd-ch1', inlineSetting: {
  pointId: 'p-sp', assetId: 'a-ch1', label: '冷冻水供水设定', text: '设定 7.0 °C', unit: '°C', minimum: 6, maximum: 10, step: 0.5,
  currentNumeric: 7, currentText: '7.0 °C', draftValue: 7, draftText: '7', disabled: false, disabledReason: '',
} });
const pump3 = row({
  assetId: 'a-p3', primaryDeviceId: 'd-p3', dotTone: 'stopped', hint: '3# 冷机没开',
  primaryAction: { label: '启动', kind: 'disabled', pointId: 'a-p3:start', capability: 'START', disabled: true, disabledReason: '联锁限制：3# 冷机没开' },
});
const busy = row({
  assetId: 'a-ct', primaryDeviceId: 'd-ct',
  primaryAction: { label: '下发中…', kind: 'busy', pointId: 'x', capability: null, disabled: true, disabledReason: '上一条指令正在处理，请等待完成' },
});

test('every device row gets its own switch and set-point chip', () => {
  const cells = controlCellsByDevice(view('type', [
    { groupId: 'g1', title: '冷机', dotTone: 'running', summary: '', totalCount: 1, expanded: true, unitAction: null, rows: [chiller1], remainingCount: 0 },
    { groupId: 'g2', title: '水泵', dotTone: 'stopped', summary: '', totalCount: 2, expanded: true, unitAction: null, rows: [pump3, busy], remainingCount: 0 },
  ]));
  assert.equal(cells['d-ch1'].kind, 'switch');
  assert.equal(cells['d-ch1'].on, true);
  assert.equal(cells['d-ch1'].setting?.text, '7.0 °C');
  assert.equal(cells['d-p3'].on, false);
  assert.equal(cells['d-p3'].disabled, true);
  assert.equal(cells['d-p3'].hint, '3# 冷机没开');
  assert.equal(cells['d-ct'].kind, 'busy');

  const groups = withControls([{ title: '冷站主设备', caption: '', devices: [{ deviceId: 'd-ch1', name: '1# 冷机' }, { deviceId: 'd-meter', name: '总电表' }] }], cells);
  assert.equal(groups[0].devices[0].control?.pointId, 'a-ch1:stop');
  assert.equal(groups[0].devices[1].control, null);

  const extra = unlistedControlRows(view('type', [
    { groupId: 'g1', title: '冷机', dotTone: 'running', summary: '', totalCount: 1, expanded: true, unitAction: null, rows: [chiller1, pump3], remainingCount: 0 },
  ]), new Set(['d-ch1']));
  assert.deepEqual(extra.map((each) => each.deviceId), ['d-p3']);
});

test('机组 tiles and rows: a unit listed by its asset gets the one-tap start or stop', () => {
  const start = { label: '起整组', kind: 'start' as const, assetId: 'u-c', pointId: 'p-c', capability: 'START_UNIT_SEQUENCE' as const, disabled: false, disabledReason: '' };
  const stop = { label: '停整组', kind: 'stop' as const, assetId: 'u-a', pointId: 'p-a', capability: 'STOP_UNIT_SEQUENCE' as const, disabled: false, disabledReason: '' };
  const none = { label: '仅调参数', kind: 'disabled' as const, pointId: '', capability: null, disabled: true, disabledReason: '该设备未配置启停控制点' };
  const unitA = row({ assetId: 'u-a', primaryDeviceId: 'ctl-a', name: 'A 机组', primaryAction: none, sequenceAction: stop });
  const unitC = row({ assetId: 'u-c', primaryDeviceId: 'ctl-c', name: 'C 机组', dotTone: 'stopped', primaryAction: none, sequenceAction: start });
  const v = view('type', [{ groupId: 'g', title: '机组', dotTone: 'running', summary: '', totalCount: 3, expanded: true, unitAction: null, rows: [unitC, unitA, pump3], remainingCount: 0 }]);

  const tiles = presentUnitTiles(v, [{ deviceId: 'dev-a', unitId: 'u-a', fill: 62, value: '62%' }]);
  assert.deepEqual(tiles.map((tile) => [tile.name, tile.state, tile.fill, tile.value, tile.action?.capability]), [
    ['A 机组', 'running', 62, '62%', 'STOP_UNIT_SEQUENCE'],
    ['C 机组', 'standby', 0, '备用', 'START_UNIT_SEQUENCE'],
  ]);

  const cells = controlCellsByDevice(v);
  const groups = withControls([{ title: '冷站主设备', caption: '', devices: [{ deviceId: 'dev-a', unitId: 'u-a', name: 'A 机组' }] }], cells);
  const control = groups[0].devices[0].control;
  assert.equal(control?.kind, 'switch');
  assert.equal(control?.on, true);
  assert.equal(control?.pointId, 'p-a');
  assert.deepEqual(unlistedControlRows(v, new Set(['dev-a', 'asset:u-a', 'd-p3'])), []);
});
