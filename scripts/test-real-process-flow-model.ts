import assert from 'node:assert/strict';
import test from 'node:test';
import type { HydraulicAnomaly, HydraulicNodeView } from '../apps/hvac-web/src/features/operations/realtime/hydraulic-schematic-model.ts';
import type { PlantReading, PlantUnit } from '../apps/hvac-web/src/features/operations/realtime/plant-model.ts';
import { collectDrawnNodeIds, flowGroup, plantEquipmentStatus, plantIssues, resolveTargetForTile } from '../apps/hvac-web/src/features/operations/realtime/process-flow-model.ts';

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
  const deviceId = rest.deviceId ?? `dev-${name}`;
  return {
    deviceId,
    deviceIds: rest.deviceIds ?? [deviceId],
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
  assert.deepEqual(plantEquipmentStatus(undefined, false), { state: 'unknown', commanding: false });
  assert.deepEqual(plantEquipmentStatus({ connection: 'ONLINE', runState: 'RUNNING' }, true, true), { state: 'locked', commanding: true });
  assert.deepEqual(plantEquipmentStatus({ connection: 'OFFLINE', runState: 'RUNNING' }, false, true), { state: 'unknown', commanding: true });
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

test('multi-device flow tiles carry asset and member IDs, detect pending commands across members, and resolve targets cleanly', () => {
  const chillerNode = node(
    unit('CH-01', 'CHILLER', {
      deviceId: 'dev-meter-1',
      deviceIds: ['dev-meter-1', 'dev-plc-1'],
      assetId: 'asset-ch-1',
    }),
  );
  const group = flowGroup('冷水机组', 'chiller', [chillerNode], new Set(), new Set(['dev-plc-1']));
  assert.equal(group.tiles[0].assetId, 'asset-ch-1');
  assert.deepEqual(group.tiles[0].memberDeviceIds, ['dev-meter-1', 'dev-plc-1']);
  assert.equal(group.tiles[0].status.commanding, true);

  const plcTarget = { assetId: 'asset-ch-1', deviceId: 'dev-plc-1' };
  const byDevice = new Map([[plcTarget.deviceId, plcTarget]]);
  const byAsset = new Map([[plcTarget.assetId, plcTarget]]);

  assert.equal(resolveTargetForTile(group.tiles[0], byDevice, byAsset), plcTarget);
  assert.equal(
    resolveTargetForTile({ deviceId: 'dev-meter-2', assetId: 'asset-ch-1', memberDeviceIds: ['dev-meter-2'] }, byDevice, byAsset),
    plcTarget,
  );
  assert.equal(
    resolveTargetForTile({ deviceId: 'dev-meter-3', assetId: 'asset-other', memberDeviceIds: ['dev-meter-3'] }, byDevice, byAsset),
    undefined,
  );

  const { drawnDeviceIds, drawnAssetIds } = collectDrawnNodeIds([
    chillerNode,
    node(unit('CT-01', 'COOLING_TOWER', { deviceId: 'dev-ct-1', deviceIds: [], assetId: null })),
  ]);
  assert.deepEqual([...drawnDeviceIds].sort(), ['dev-ct-1', 'dev-meter-1', 'dev-plc-1']);
  assert.deepEqual([...drawnAssetIds], ['asset-ch-1']);
});
