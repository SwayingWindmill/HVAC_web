import assert from 'node:assert/strict';
import test from 'node:test';
import type { PlantUnit } from '../apps/hvac-web/src/features/operations/realtime/plant-model.ts';
import { buildDeviceDirectory, defaultDeviceId, deviceIssues } from '../apps/hvac-web/src/features/operations/systems-devices/device-ledger.ts';

function unit(name: string, category: PlantUnit['category'], extra: Partial<PlantUnit> & { tags?: Record<string, string> } = {}): PlantUnit {
  const { tags, ...rest } = extra;
  const row = {
    device: { displayName: name, tags },
    space: { state: 'bound', space: { displayName: '机房 B1' } },
    binding: { state: 'unbound' },
  };
  const base = {
    deviceId: `dev-${name}`,
    unitId: `unit-${name}`,
    deviceIds: [`dev-${name}`],
    name,
    category,
    assetId: `asset-${name}`,
    connection: 'ONLINE',
    runState: 'RUNNING',
    faultCode: null,
    hasStaleData: false,
    offlineMemberCount: 0,
    row,
    reading: () => null,
    ...rest,
  };
  return { ...base, members: [base] } as unknown as PlantUnit;
}

test('devices that need a person come first, worst first, and are not listed again under their category', () => {
  const directory = buildDeviceDirectory([
    unit('CH-1', 'CHILLER'),
    unit('CH-2', 'CHILLER', { hasStaleData: true }),
    unit('CHWP-3', 'CHILLED_WATER_PUMP', { runState: 'FAULT' }),
    unit('CT-2', 'COOLING_TOWER'),
    unit('METER', 'METER', { connection: 'OFFLINE' }),
  ], { lockedAssetIds: new Set(['asset-CT-2']) });

  assert.deepEqual(directory.groups.map((group) => group.title), ['需要处理', '冷水机组']);
  assert.deepEqual(directory.groups[0].entries.map((entry) => entry.unit.name), ['CHWP-3', 'METER', 'CT-2', 'CH-2']);
  assert.equal(directory.groups[0].entries[2].status.state, 'locked');
  assert.deepEqual(directory.groups[1].entries.map((entry) => entry.unit.name), ['CH-1']);
  assert.equal(directory.attention, 4);
  assert.equal(defaultDeviceId(directory), 'dev-CHWP-3');
});

test('a meter or sensor gets no equipment symbol; with no problem the page opens on the first device', () => {
  const directory = buildDeviceDirectory([unit('METER', 'METER'), unit('CH-1', 'CHILLER')]);
  const meter = directory.groups.flatMap((group) => group.entries).find((entry) => entry.unit.name === 'METER');
  assert.equal(meter?.kind, null);
  assert.equal(directory.groups[0].entries[0].kind, 'chiller');
  assert.equal(defaultDeviceId(directory), 'dev-CH-1');
});

test('an offline device reports only that it is offline: its fault and lock are no longer known', () => {
  const offline = unit('CWP-1', 'COOLING_WATER_PUMP', { connection: 'OFFLINE', runState: 'FAULT', hasStaleData: true });
  assert.deepEqual(deviceIssues(offline, true).map((issue) => issue.label), ['离线']);
  const faulted = unit('CWP-2', 'COOLING_WATER_PUMP', { runState: 'FAULT', faultCode: 'E07', offlineMemberCount: 1 });
  assert.deepEqual(deviceIssues(faulted, false).map((issue) => issue.label), ['故障 E07', '部分离线']);
});

test('search matches name, location, category and tags, and counts what it shows', () => {
  const units = [unit('冷机 1#', 'CHILLER', { tags: { vendor: 'carrier' } }), unit('冷冻泵 1#', 'CHILLED_WATER_PUMP')];
  assert.equal(buildDeviceDirectory(units, { query: 'VENDOR:car' }).shown, 1);
  assert.equal(buildDeviceDirectory(units, { query: '冷冻水泵' }).groups[0].entries[0].unit.name, '冷冻泵 1#');
  assert.equal(buildDeviceDirectory(units, { query: '机房' }).shown, 2);
  const none = buildDeviceDirectory(units, { query: '不存在' });
  assert.equal(none.groups.length, 0);
  assert.equal(none.total, 2);
});
