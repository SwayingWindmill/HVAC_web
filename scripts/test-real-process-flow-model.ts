import assert from 'node:assert/strict';
import test from 'node:test';
import type { HydraulicAnomaly, HydraulicNodeView } from '../apps/hvac-web/src/features/operations/realtime/hydraulic-schematic-model.ts';
import type { PlantReading, PlantUnit } from '../apps/hvac-web/src/features/operations/realtime/plant-model.ts';
import { flowGroup, plantEquipmentStatus, plantIssues, powerSplit } from '../apps/hvac-web/src/features/operations/realtime/process-flow-model.ts';

function reading(label: string, numeric: number, unit: string | null, current = true): PlantReading {
  return {
    label,
    display: String(numeric),
    unit,
    numeric,
    current,
    lowConfidence: false,
    measurement: undefined,
    probeOffsets: undefined,
    normal: null,
    state: 'PRESENT',
    freshness: current ? 'FRESH' : 'STALE',
    sampledAt: '2026-11-30T06:00:00.000Z',
  } as unknown as PlantReading;
}

function unit(name: string, category: PlantUnit['category'], extra: Partial<PlantUnit> & { readings?: Record<string, PlantReading> } = {}): PlantUnit {
  const { readings = {}, ...rest } = extra;
  return {
    deviceId: `dev-${name}`,
    unitId: `unit-${name}`,
    name,
    category,
    assetId: `asset-${name}`,
    connection: 'ONLINE',
    runState: 'RUNNING',
    faultCode: null,
    reading: (key: string) => readings[key] ?? null,
    ...rest,
  } as unknown as PlantUnit;
}

function node(device: PlantUnit, primary: PlantReading | null = null): HydraulicNodeView {
  return { device, primaryReading: primary, secondaryReading: null, branchCode: null, valves: [], hasIssue: false };
}

test('an offline machine shows an unknown state, never its last run state', () => {
  assert.equal(plantEquipmentStatus({ connection: 'OFFLINE', runState: 'RUNNING' }, false).state, 'unknown');
  assert.equal(plantEquipmentStatus({ connection: 'ONLINE', runState: 'FAULT' }, true).state, 'fault');
  assert.equal(plantEquipmentStatus({ connection: 'ONLINE', runState: 'RUNNING' }, true).state, 'locked');
  assert.equal(plantEquipmentStatus({ connection: 'ONLINE', runState: 'STOPPED' }, false).state, 'stopped');
  assert.equal(plantEquipmentStatus({ connection: 'ONLINE', runState: 'UNKNOWN' }, false).state, 'unknown');
});

test('a group names its faulted machine before any reading, and joins running readings that share a unit', () => {
  const faulted = flowGroup('冷却泵', 'condenser-pump', [
    node(unit('CWP-01', 'COOLING_WATER_PUMP'), reading('频率', 42, 'Hz')),
    node(unit('CWP-03', 'COOLING_WATER_PUMP', { runState: 'FAULT' })),
  ], new Set());
  assert.deepEqual(faulted.note, { text: 'CWP-03 故障', tone: 'fault' });
  assert.equal(faulted.running, 1);
  assert.equal(faulted.tiles[1].label, 'CWP-03，故障');

  const chillers = flowGroup('冷水机组', 'chiller', [
    node(unit('CH-A', 'CHILLER'), reading('负载', 68, '%')),
    node(unit('CH-B', 'CHILLER'), reading('负载', 66, '%')),
    node(unit('CH-C', 'CHILLER', { runState: 'STOPPED' }), reading('负载', 0, '%')),
  ], new Set(['asset-CH-B']));
  assert.deepEqual(chillers.note, { text: '负载 68 · 66 %', tone: 'neutral' });
  assert.equal(chillers.tiles[1].status.state, 'locked');

  const stopped = flowGroup('冷却塔', 'cooling-tower', [node(unit('CT-01', 'COOLING_TOWER', { runState: 'STOPPED' }))], new Set());
  assert.deepEqual(stopped.note, { text: '全部停止', tone: 'muted' });
});

test('the power split sums machine meters and leaves the unexplained plant power as 其他', () => {
  const split = powerSplit({
    totalPower: reading('总功率', 412, 'kW'),
    units: [
      unit('CH-A', 'CHILLER', { readings: { 'chiller.power': reading('功率', 200, 'kW') } }),
      unit('CH-B', 'CHILLER', { readings: { 'chiller.power': reading('功率', 130, 'kW') } }),
      unit('CHWP-01', 'CHILLED_WATER_PUMP', { readings: { 'chwp.power': reading('功率', 38, 'kW') } }),
      unit('CHWP-02', 'CHILLED_WATER_PUMP', { readings: { 'chwp.power': reading('功率', 20, 'kW', false) } }),
      unit('CT-01', 'COOLING_TOWER'),
    ],
  });
  assert.ok(split);
  assert.deepEqual(split.shares.map((share) => [share.label, share.kw]), [['冷水机组', 330], ['冷冻泵', 38], ['其他', 44]]);
  assert.equal(split.totalKw, 412);
  assert.deepEqual(split.unmetered, ['冷却塔']);

  assert.equal(powerSplit({ totalPower: reading('总功率', 412, 'kW'), units: [unit('CH-A', 'CHILLER')] }), null);
});

test('faults lead the issue list, then offline machines and water-loop warnings', () => {
  const anomaly: HydraulicAnomaly = { code: 'LOW_DELTA_T_HIGH_FLOW', severity: 'warning', title: '大流量小温差', detail: '', deviceId: 'dev-CH-A' };
  const issues = plantIssues({
    units: [
      unit('CHWP-02', 'CHILLED_WATER_PUMP', { connection: 'OFFLINE' }),
      unit('CWP-03', 'COOLING_WATER_PUMP', { runState: 'FAULT', faultCode: 'E12' }),
      unit('ZONE-1', 'ZONE', { connection: 'OFFLINE' }),
    ],
  }, [anomaly]);
  assert.deepEqual(issues.map((issue) => [issue.severity, issue.title]), [
    ['critical', 'CWP-03 故障 E12'],
    ['minor', 'CHWP-02 离线'],
    ['minor', '大流量小温差'],
  ]);
});
