import assert from 'node:assert/strict';
import test from 'node:test';
import { GatewayError } from '../miniprogram/lib/gateway.ts';
import { buildPlant, deviceSnapshotKeyBatches, fetchPlantDevice, snapshotBatches, type Snapshot } from '../miniprogram/lib/plant.ts';
import { assetModel, recordedAt, snapshots } from './recorded.ts';


test('current values are asked for every device and its observed points, within the gateway batch limits', () => {
  const [only, ...rest] = snapshotBatches(assetModel);
  assert.equal(rest.length, 0);
  assert.equal(only.length, assetModel.devices.length);
  const chiller = only.find((request) => request.deviceId === '018f3e00-4000-7000-8000-000000000001')!;
  // Commands are written, never observed. Keys go sorted, as the web asks for them.
  assert.deepEqual(chiller.keys, [
    'chilled_water_temperature_setpoint', 'compressor_load', 'cooling_capacity', 'cop', 'entering_chilled_water_temperature',
    'entering_cooling_water_temperature', 'fault_code', 'leaving_chilled_water_temperature', 'load_limit', 'power', 'run_state',
  ]);

  // At most 100 devices, 64 keys per device item, and 2,048 total keys go in one batchGet request.
  const devices = Array.from({ length: 150 }, (_, index) => ({ id: `device-${index}`, displayName: `D${index}`, deviceType: 'POWER_METER' }));
  const telemetryPoints = devices.flatMap((device) => Array.from({ length: 10 }, (_, index) => ({
    reportingDeviceId: device.id, pointCode: `p${index}`, sourceKey: `hvac_meter.p${index}`, displayName: `p${index}`,
    pointType: 'TELEMETRY', valueType: 'NUMBER', status: 'ACTIVE',
  })));
  assert.deepEqual(snapshotBatches({ assets: [], devices, telemetryPoints, relationships: [] }).map((batch) => batch.length), [100, 50]);

  const cappedDevices = devices.slice(0, 45);
  const fiftyKeyPoints = cappedDevices.flatMap((device) => Array.from({ length: 50 }, (_, index) => ({
    reportingDeviceId: device.id, pointCode: `k${index}`, sourceKey: `hvac_meter.k${index}`, displayName: `k${index}`,
    pointType: 'TELEMETRY', valueType: 'NUMBER', status: 'ACTIVE',
  })));
  assert.deepEqual(snapshotBatches({ assets: [], devices: cappedDevices, telemetryPoints: fiftyKeyPoints, relationships: [] }).map((batch) => batch.length), [40, 5]);

  const wide = telemetryPoints.flatMap((point) => Array.from({ length: 30 }, (_, index) => ({ ...point, pointCode: `${point.pointCode}-${index}` })));
  const wideBatches = snapshotBatches({ assets: [], devices, telemetryPoints: wide, relationships: [] });
  assert.ok(wideBatches.length <= 25, `expected efficient bin-packing into <= 25 batches, got ${wideBatches.length}`);
  const requestedKeysByDevice = new Map<string, number>();
  for (const batch of wideBatches) {
    assert.ok(batch.length <= 100);
    const seenIds = new Set<string>();
    let totalKeys = 0;
    for (const req of batch) {
      assert.equal(seenIds.has(req.deviceId), false);
      seenIds.add(req.deviceId);
      assert.ok(req.keys.length <= 64);
      totalKeys += req.keys.length;
      requestedKeysByDevice.set(req.deviceId, (requestedKeysByDevice.get(req.deviceId) ?? 0) + req.keys.length);
    }
    assert.ok(totalKeys <= 2048);
  }
  assert.equal(requestedKeysByDevice.size, 150);
  assert.ok([...requestedKeysByDevice.values()].every((count) => count === 300));

  // A single device with >64 observed keys is split across distinct batchGet calls without exceeding 64 keys per request.
  const denseDevice = { id: 'dev-dense', displayName: 'Dense', deviceType: 'CHILLER' };
  const densePoints = Array.from({ length: 130 }, (_, index) => ({
    reportingDeviceId: 'dev-dense',
    pointCode: index === 0 ? 'run_state' : `p_${String(index).padStart(3, '0')}`,
    sourceKey: index === 0 ? 'chiller.run_state' : `chiller.p_${index}`,
    displayName: `Point ${index}`,
    pointType: index === 0 ? 'STATE' : 'TELEMETRY',
    valueType: index === 0 ? 'STRING' : 'NUMBER',
    status: 'ACTIVE',
  }));
  const denseBatches = snapshotBatches({ assets: [], devices: [denseDevice], telemetryPoints: densePoints, relationships: [] });
  assert.deepEqual(denseBatches.map((batch) => batch.map((req) => req.keys.length)), [[64], [64], [2]]);
  const mergedPlant = buildPlant(
    { assets: [], devices: [denseDevice], telemetryPoints: densePoints, relationships: [] },
    {
      items: [
        {
          deviceId: 'dev-dense',
          status: 'OK',
          snapshot: {
            evaluationAvailability: 'AVAILABLE',
            presence: { applicability: 'APPLICABLE', currentState: 'ONLINE' },
            values: [{ key: 'p_001', state: 'PRESENT', value: 12, freshness: 'FRESH', quality: 'GOOD' }],
          },
        },
        {
          deviceId: 'dev-dense',
          status: 'OK',
          snapshot: {
            evaluationAvailability: 'AVAILABLE',
            presence: { applicability: 'APPLICABLE', currentState: 'ONLINE' },
            values: [{ key: 'run_state', state: 'PRESENT', value: 'RUNNING', freshness: 'FRESH', quality: 'GOOD' }],
          },
        },
      ],
    },
    recordedAt,
  );
  assert.equal(mergedPlant.devices[0].runState, 'RUNNING');
});

test('fetchPlantDevice calls only the single-device observation-snapshot endpoint and caches asset-model across refreshes', async () => {
  const chillerId = '018f3e00-4000-7000-8000-000000000001';
  const chillerSnapshot = (snapshots.items as { deviceId: string; snapshot?: Snapshot }[]).find((item) => item.deviceId === chillerId)!.snapshot!;
  const siteId = 'site-1';
  const calls: string[] = [];

  const client = {
    async get<T>(path: string): Promise<T> {
      calls.push(path);
      if (path === `/api/v1/sites/${siteId}/asset-model`) return assetModel as T;
      if (path.startsWith(`/api/v1/devices/${chillerId}/observation-snapshot`)) return chillerSnapshot as T;
      throw new Error(`unexpected GET ${path}`);
    },
  };

  const first = await fetchPlantDevice(client, siteId, chillerId, false, recordedAt);
  const second = await fetchPlantDevice(client, siteId, chillerId, false, recordedAt);
  const refreshed = await fetchPlantDevice(client, siteId, chillerId, true, recordedAt);

  assert.equal(calls.filter((path) => path.endsWith('/asset-model')).length, 2);
  const snapshotCalls = calls.filter((path) => path.includes('/observation-snapshot'));
  assert.equal(snapshotCalls.length, 3);
  assert.ok(snapshotCalls.every((path) => path.startsWith(`/api/v1/devices/${chillerId}/observation-snapshot?keys=`)));

  const expected = buildPlant(assetModel, snapshots, recordedAt).devices.find((device) => device.deviceId === chillerId)!;
  for (const device of [first, second, refreshed]) {
    assert.ok(device !== null);
    assert.equal(device.name, expected.name);
    assert.equal(device.connection, expected.connection);
    assert.equal(device.runState, expected.runState);
    assert.deepEqual(device.readings, expected.readings);
  }
});

test('fetchPlantDevice degrades 404 snapshots, chunks >64 keys, omits keys when empty, and skips unknown devices', async () => {
  const chillerId = '018f3e00-4000-7000-8000-000000000001';
  const siteId = 'site-1';
  const missingSnapshot = await fetchPlantDevice({
    async get<T>(path: string): Promise<T> {
      if (path.endsWith('/asset-model')) return assetModel as T;
      throw new GatewayError('RESOURCE_NOT_FOUND', 404);
    },
  }, siteId, chillerId, true, recordedAt);
  assert.ok(missingSnapshot !== null);
  assert.equal(missingSnapshot.connection, 'UNKNOWN');
  assert.ok(missingSnapshot.readings.every((reading) => reading.display === '—' && reading.sampledAt === null));

  const manyPointsModel = {
    assets: [],
    devices: [
      { id: 'dev-many', displayName: 'Many', deviceType: 'CHILLER' },
      { id: 'dev-empty', displayName: 'Empty', deviceType: 'POWER_METER' },
    ],
    telemetryPoints: Array.from({ length: 130 }, (_, index) => ({
      reportingDeviceId: 'dev-many',
      pointCode: `p_${String(index).padStart(3, '0')}`,
      sourceKey: `chiller.p_${index}`,
      displayName: `P${index}`,
      pointType: index === 0 ? 'COMMAND' : 'TELEMETRY',
      valueType: 'NUMBER',
      status: 'ACTIVE',
    })),
    relationships: [],
  };
  assert.deepEqual(deviceSnapshotKeyBatches(manyPointsModel, 'dev-many').map((batch) => batch.length), [64, 64, 1]);
  assert.deepEqual(deviceSnapshotKeyBatches(manyPointsModel, 'dev-empty'), [[]]);

  const multiCalls: string[] = [];
  const multiDevice = await fetchPlantDevice({
    async get<T>(path: string): Promise<T> {
      multiCalls.push(path);
      if (path.endsWith('/asset-model')) return manyPointsModel as T;
      return { evaluationAvailability: 'AVAILABLE', presence: { applicability: 'APPLICABLE', currentState: 'ONLINE' }, values: [] } as T;
    },
  }, siteId, 'dev-many', true, recordedAt);
  assert.ok(multiDevice !== null);
  assert.equal(multiCalls.filter((path) => path.includes('/observation-snapshot')).length, 3);

  const emptyDeviceCalls: string[] = [];
  await fetchPlantDevice({
    async get<T>(path: string): Promise<T> {
      emptyDeviceCalls.push(path);
      if (path.endsWith('/asset-model')) return manyPointsModel as T;
      return { evaluationAvailability: 'AVAILABLE', presence: { applicability: 'APPLICABLE', currentState: 'ONLINE' }, values: [] } as T;
    },
  }, siteId, 'dev-empty', true, recordedAt);
  assert.deepEqual(emptyDeviceCalls, [`/api/v1/sites/${siteId}/asset-model`, '/api/v1/devices/dev-empty/observation-snapshot']);

  let snapshotTouched = false;
  const unknown = await fetchPlantDevice({
    async get<T>(path: string): Promise<T> {
      if (path.endsWith('/asset-model')) return manyPointsModel as T;
      snapshotTouched = true;
      throw new Error('should not be called');
    },
  }, siteId, 'missing-device', true, recordedAt);
  assert.equal(unknown, null);
  assert.equal(snapshotTouched, false);
});
