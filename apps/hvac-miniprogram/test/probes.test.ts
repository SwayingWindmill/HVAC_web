import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPlant } from '../miniprogram/lib/plant.ts';
import { findProbes, loadLastHeard, presentProbes } from '../miniprogram/lib/probes.ts';

const now = new Date('2026-12-11T06:30:00Z');
const fresh = '2026-12-11T06:29:30Z';

// A concentrator as the edge gateway publishes it: temperature, signal and status on three devices.
const TEMPERATURE = 'dev-temperature';
const RSSI = 'dev-rssi';
const STATUS = 'dev-status';

const point = (deviceId: string, code: string, displayName: string, unit: string | null, valueType = 'NUMBER') => ({
  reportingDeviceId: deviceId, pointCode: code, sourceKey: code, displayName, pointType: 'TELEMETRY', valueType, unit, status: 'ACTIVE',
});

const assetModel = {
  assets: [],
  devices: [
    { id: TEMPERATURE, displayName: '温度采集模块（UID 20）', deviceType: 'TEMPERATURE_MODULE' },
    { id: RSSI, displayName: '温度采集模块信号强度（UID 20）', deviceType: 'TEMPERATURE_MODULE' },
    { id: STATUS, displayName: '温度采集模块通道状态（UID 20）', deviceType: 'TEMPERATURE_MODULE' },
  ],
  telemetryPoints: [
    point(TEMPERATURE, 't12', '冷却塔出水温度', 'Cel'),
    point(TEMPERATURE, 't18', '冷冻水总供水温度 1', 'Cel'),
    point(TEMPERATURE, 't53', '大厅室内温度', 'Cel'),
    point(TEMPERATURE, 't54', '宴会厅室内温度', 'Cel'),
    point(RSSI, 'rssi18', '冷冻水总供水 1（通道 18）信号强度', 'dBm'),
    point(RSSI, 'rssi53', '大厅室内（通道 53）信号强度', 'dBm'),
    point(STATUS, 'status12', '冷却塔出水（通道 12）通信状态', null, 'STRING'),
    point(STATUS, 'status18', '冷冻水总供水 1（通道 18）通信状态', null, 'STRING'),
    point(STATUS, 'status53', '大厅室内（通道 53）通信状态', null, 'STRING'),
    point(STATUS, 'status54', '宴会厅室内（通道 54）通信状态', null, 'STRING'),
    point(STATUS, 'online_count', '在线探头数', null),
  ],
  relationships: [],
};

const value = (key: string, v: unknown, quality = 'GOOD', unit: string | null = null) => ({
  key, state: 'PRESENT', value: v, unit, sampledAt: fresh, freshness: 'FRESH', quality, qualityReasons: quality === 'GOOD' ? [] : ['SOURCE_UNTRUSTED'],
});
const snapshot = (deviceId: string, values: unknown[]) => ({
  deviceId, status: 'OK', snapshot: { evaluationAvailability: 'AVAILABLE', presence: { applicability: 'NOT_APPLICABLE' }, values },
});

const plant = buildPlant(assetModel, {
  items: [
    snapshot(TEMPERATURE, [value('t12', 0, 'PARTIAL', 'Cel'), value('t18', 5.04, 'GOOD', 'Cel'), value('t53', 19.7, 'GOOD', 'Cel'), value('t54', 0, 'PARTIAL', 'Cel')]),
    snapshot(RSSI, [value('rssi18', -78), value('rssi53', -106)]),
    snapshot(STATUS, [value('status12', 'OFFLINE'), value('status18', 'ONLINE'), value('status53', 'ONLINE'), value('status54', 'OFFLINE'), value('online_count', 2)]),
  ],
} as never, now);

test('a probe is each status channel, named by the place it measures', () => {
  const probes = findProbes(plant);
  assert.deepEqual(probes.map((probe) => [probe.channel, probe.name, probe.state, probe.rssiDbm]), [
    [12, '冷却塔出水', 'offline', null],
    [18, '冷冻水总供水 1', 'online', -78],
    [53, '大厅室内', 'online', -106],
    [54, '宴会厅室内', 'offline', null],
  ]);
  assert.equal(probes[0].temperatureDeviceId, TEMPERATURE);
});

test('the 探头 segment puts the probe that dropped most recently first and says how long each has been quiet', () => {
  const view = presentProbes(findProbes(plant), { 12: '2026-12-10T22:00:00Z', 54: '2026-12-11T05:00:00Z' }, now);
  assert.equal(view.total, 4);
  assert.equal(view.onlineCount, 2);
  assert.deepEqual(view.quiet.map((row) => [row.name, row.detail]), [
    ['宴会厅室内', '通道 54 · 离线 1 小时'],
    ['冷却塔出水', '通道 12 · 离线 8 小时'],
  ]);
  assert.deepEqual(view.online.map((row) => [row.name, row.detail, row.value, row.unit, row.weak]), [
    ['冷冻水总供水 1', '通道 18', '5.0', '°C', false],
    ['大厅室内', '通道 53 · 信号弱 −106 dBm', '19.7', '°C', true],
  ]);
});

test('a quiet probe reads 刚离线 within the hour, in days past two days, and past the lookback says so', () => {
  const probes = findProbes(plant);
  const details = (heard: Record<number, string | null>) => presentProbes(probes, heard, now).quiet.map((row) => row.detail);
  assert.deepEqual(details({ 12: '2026-12-11T06:00:00Z', 54: '2026-12-08T06:00:00Z' }), ['通道 12 · 刚离线', '通道 54 · 离线 3 天']);
  assert.deepEqual(details({ 12: null }), ['通道 12 · 离线超过 7 天', '通道 54 · 离线']);
});

test('a status that is no longer reported is 状态读不到, not online', () => {
  const stalePlant = buildPlant(assetModel, {
    items: [snapshot(STATUS, [{ ...value('status18', 'ONLINE'), freshness: 'STALE' }])],
  } as never, now);
  const view = presentProbes(findProbes(stalePlant), {}, now);
  assert.ok(view.quiet.some((row) => row.detail === '通道 18 · 状态读不到'));
  assert.equal(view.online.length, 0);
});

test('when a quiet probe last read well comes from its temperature history: the last hour with a good reading', async () => {
  const requests: unknown[] = [];
  const client = {
    post: async <T>(path: string, body: unknown): Promise<T> => {
      requests.push({ path, body });
      return {
        buckets: [
          { telemetryKey: 't12', periodEnd: '2026-12-10T21:00:00Z', quality: { good: 60 } },
          { telemetryKey: 't12', periodEnd: '2026-12-10T22:00:00Z', quality: { good: 8 } },
          { telemetryKey: 't12', periodEnd: '2026-12-10T23:00:00Z', quality: { good: 0 } },
        ],
      } as T;
    },
  };
  const heard = await loadLastHeard(client, { timezone: 'Asia/Shanghai' }, findProbes(plant), now);
  assert.deepEqual(heard, { 12: '2026-12-10T22:00:00Z', 54: null });
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0], {
    path: '/api/v1/telemetry/device-series:aggregate',
    body: {
      deviceId: TEMPERATURE, keys: ['t12', 't54'], from: '2026-12-04T06:00:00.000Z', to: '2026-12-11T06:30:00.000Z',
      granularity: 'HOUR', timezone: 'Asia/Shanghai', qualityPolicy: 'USABLE',
    },
  });
});

test('a site without probes has no 探头 segment to show', () => {
  assert.deepEqual(findProbes(buildPlant({ ...assetModel, telemetryPoints: [] }, { items: [] } as never, now)), []);
});
