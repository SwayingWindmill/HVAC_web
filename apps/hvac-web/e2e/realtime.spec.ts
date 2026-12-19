import { readFileSync } from 'node:fs';
import { SITE_ID } from './gateway';
import { expect, test } from './test';

let consoleErrors: string[] = [];
let pageErrors: string[] = [];

test.beforeEach(({ page }) => {
  consoleErrors = [];
  pageErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });
  page.on('pageerror', (error) => {
    pageErrors.push(error.message);
  });
});

test.afterEach(() => {
  expect(consoleErrors, 'unexpected console errors').toEqual([]);
  expect(pageErrors, 'unexpected page errors').toEqual([]);
});

test('the plant view shows current plant figures from the Snapshot', async ({ page }) => {
  await page.goto(`/operations/realtime?site=${SITE_ID}`);
  const metrics = page.locator('[data-slot="page-metrics"]');
  await expect(metrics).toContainText('冷站 COP');
  await expect(metrics).toContainText(/\d\.\d{2}/);
  await expect(page.getByRole('link', { name: /主要设备 4 \/ 4 运行/ })).toBeVisible();
  const flow = page.getByRole('region', { name: '冷站流程' });
  await expect(flow.getByRole('group', { name: '末端' })).toContainText(/24\.1\s*°C/);
  // Without a realtime grant the page says it is polling rather than pretending to stream.
  await expect(page.getByText('每 30 秒刷新')).toBeVisible();
  // …and the header says nothing is subscribed instead of reporting a lost connection.
  const status = page.getByTestId('real-realtime-status');
  await expect(status).toHaveAttribute('data-realtime-state', 'idle');
  await expect(status).toHaveText('未订阅');
});

test('only readings with a registered normal range draw a range bar', async ({ page }) => {
  await page.goto(`/operations/realtime?site=${SITE_ID}`);
  const bars = page.getByRole('region', { name: '冷站流程' }).locator('[data-slot="range-bar"]');
  // The fixture registers 6–9 °C on the chilled supply temperature only; no other reading invents a range.
  await expect(bars).toHaveCount(1);
  await expect(bars).toHaveAttribute('aria-label', /6.*9/);
});

test('the power breakdown lives in 能耗分析; the realtime aside only links there', async ({ page }) => {
  await page.goto(`/operations/realtime?site=${SITE_ID}`);
  await expect(page.getByRole('region', { name: '电用在哪' })).toHaveCount(0);
  await page.getByRole('region', { name: '用电去向' }).getByRole('link', { name: '前往能耗分析' }).click();
  await expect(page).toHaveURL(/\/energy-analysis\/consumption\?/);
});

test('choosing a trend window keeps it in the URL', async ({ page }) => {
  await page.goto(`/operations/realtime?site=${SITE_ID}`);
  await page.getByRole('radio', { name: '24 小时' }).click();
  await expect(page).toHaveURL(/window=24h/);
});

test('the plant machines open from the running count in the equipment ledger', async ({ page }) => {
  await page.goto(`/operations/realtime?site=${SITE_ID}`);
  await page.getByRole('link', { name: /主要设备/ }).click();
  await expect(page).toHaveURL(/\/operations\/systems-devices\?/);
  await expect(page.getByRole('navigation', { name: '设备目录' }).getByRole('link', { name: /CHWP-01/ })).toBeVisible();
});

test('missing quarter-hour buckets break the realtime trend curve instead of bridging across an outage', async ({ page, gateway }) => {
  gateway.aggregateHandler = (query) => {
    if (query.granularity !== 'QUARTER_HOUR' || !query.keys.includes('active_power')) return undefined;
    const fromMs = Date.parse(query.from);
    const quarterMs = 15 * 60_000;
    const indices = [0, 1, 2, 3, 8, 9, 10, 11];
    const buckets = indices.map((index) => ({
      telemetryKey: 'active_power',
      pointId: '01910000-0000-7000-8000-000000000035',
      pointRevision: 1,
      pointType: 'TELEMETRY',
      unit: 'kW',
      periodStart: new Date(fromMs + index * quarterMs).toISOString(),
      periodEnd: new Date(fromMs + (index + 1) * quarterMs).toISOString(),
      quality: { good: 60, partial: 0, estimated: 0, manual: 0, stale: 0, invalid: 0 },
      completeness: 1,
      gauge: { average: 210 + index, minimum: 200, maximum: 225, first: 210, last: 215, sampleCount: 60 },
    }));
    return {
      body: {
        schemaVersion: 1,
        tenantId: '018f3d00-0000-7000-8000-000000000001',
        siteId: SITE_ID,
        deviceId: query.deviceId,
        buckets,
        metadata: {
          requestedFrom: query.from,
          requestedTo: query.to,
          granularity: 'QUARTER_HOUR',
          timezone: query.timezone,
          qualityPolicy: query.qualityPolicy,
          projectionWatermark: query.to,
          returnedBuckets: buckets.length,
        },
      },
    };
  };

  await page.goto(`/operations/realtime?site=${SITE_ID}`);
  const plant = page.getByRole('region', { name: '制冷量与功率' });
  const curve = plant.locator('path.recharts-area-curve').first();
  await expect(curve).toBeVisible();
  const pathD = (await curve.getAttribute('d')) ?? '';
  expect(pathD.match(/M/g)?.length).toBe(2);
});

test('displays banquet indoor temperature and wireless concentrator telemetry without overflow or console errors', async ({ page, gateway }) => {
  const zoneDeviceId = '018f3e00-4000-7000-8000-000000000008';
  const moduleDeviceId = '018f3e00-4000-7000-8000-000000000020';
  const zonePoint = gateway.assetModel.telemetryPoints.find(
    (point: { reportingDeviceId: string; sourceKey: string }) =>
      point.reportingDeviceId === zoneDeviceId && point.sourceKey === 'zone.temperature',
  );
  const zoneSnapshotItem = gateway.snapshots.items.find(
    (item: { deviceId: string }) => item.deviceId === zoneDeviceId,
  );
  expect(zonePoint).toBeTruthy();
  expect(zoneSnapshotItem).toBeTruthy();

  let nextPointSuffix = 101;
  const clonePoint = (pointCode: string, sourceKey: string, displayName: string, unit: string, reportingDeviceId: string) => ({
    ...zonePoint,
    id: `01910000-0000-7000-8000-10000000${String(nextPointSuffix++).padStart(4, '0')}`,
    reportingDeviceId,
    pointCode,
    sourceKey,
    displayName,
    unit,
  });

  const nextDevices = [
    ...gateway.assetModel.devices,
    {
      ...gateway.assetModel.devices.find((device: { id: string }) => device.id === zoneDeviceId),
      id: moduleDeviceId,
      code: 'temperature-module',
      displayName: '无线测温集中器 (UID 20)',
      deviceType: 'TEMPERATURE_MODULE',
    },
  ];
  const nextPoints = [
    ...gateway.assetModel.telemetryPoints,
    clonePoint('banquet_room_temperature', 'zone.banquet_temperature', '宴会厅室内温度', 'Cel', zoneDeviceId),
    clonePoint('t14', 'acquisition.t14', '冷却水塔水 2（通道 14）', 'Cel', moduleDeviceId),
    clonePoint('t11', 'acquisition.t11', '冷却塔内侧总管（通道 11）', 'Cel', moduleDeviceId),
    clonePoint('t51', 'acquisition.t51', '冷却塔内侧总管（通道 51）', 'Cel', moduleDeviceId),
    clonePoint('t12', 'acquisition.t12', '冷却塔出水（通道 12）', 'Cel', moduleDeviceId),
    clonePoint('t55', 'acquisition.t55', '冷却塔出水（通道 55）', 'Cel', moduleDeviceId),
    clonePoint('v1', 'acquisition.v1', 'A 机组冷冻水出水（通道 1）电池电压', 'mV', moduleDeviceId),
    clonePoint('rssi1', 'acquisition.rssi1', 'A 机组冷冻水出水（通道 1）信号强度', 'dBm', moduleDeviceId),
  ];

  gateway.assetModel = {
    ...gateway.assetModel,
    devices: nextDevices,
    telemetryPoints: nextPoints,
    counts: {
      ...gateway.assetModel.counts,
      deviceEndpoints: nextDevices.length,
      points: nextPoints.length,
    },
  };

  const baseValue = zoneSnapshotItem.snapshot.values[0];
  const makeValue = (key: string, value: number, unit: string) => ({
    ...baseValue,
    key,
    state: 'PRESENT',
    value,
    valueType: 'NUMBER',
    unit,
    freshness: 'FRESH',
    quality: 'GOOD',
  });
  zoneSnapshotItem.snapshot.values.push(makeValue('banquet_room_temperature', 25.4, 'Cel'));
  zoneSnapshotItem.snapshot.values.sort((left: { key: string }, right: { key: string }) => left.key.localeCompare(right.key));
  gateway.snapshots.items.push({
    requestId: `assets-0-0-${moduleDeviceId}`,
    deviceId: moduleDeviceId,
    status: 'OK',
    snapshot: {
      ...zoneSnapshotItem.snapshot,
      deviceId: moduleDeviceId,
      values: [
        makeValue('t14', 33.8, 'Cel'),
        makeValue('t11', 31.2, 'Cel'),
        makeValue('t51', 31.2, 'Cel'),
        makeValue('t12', 30.7, 'Cel'),
        makeValue('t55', 30.7, 'Cel'),
        makeValue('v1', 3550, 'mV'),
        makeValue('rssi1', -62, 'dBm'),
      ].sort((left, right) => left.key.localeCompare(right.key)),
    },
  });

  await page.goto(`/operations/realtime?site=${SITE_ID}`);
  const terminals = page.getByRole('region', { name: '冷站流程' }).getByRole('group', { name: '末端' });
  await expect(terminals).toContainText('24.1');
  await expect(terminals).toContainText('25.4');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (process.env.PR1_LANE1_SCREENSHOT) {
    await page.screenshot({ path: process.env.PR1_LANE1_SCREENSHOT, fullPage: true });
  }

  await page.goto(`/operations/systems-devices?site=${SITE_ID}`);
  await page.getByRole('navigation', { name: '设备目录' }).getByRole('link', { name: /无线测温集中器 \(UID 20\)/ }).click();
  const inspector = page.getByRole('article', { name: '无线测温集中器 (UID 20)' });
  await expect(inspector).toContainText('无线测温集中器 (UID 20)');
  await expect(inspector).toContainText('33.8');
  await expect(inspector).toContainText('31.2');
  await expect(inspector).toContainText('30.7');
  await expect(inspector).toContainText('3550');
  await expect(inspector).toContainText('mV');
  await expect(inspector).toContainText('-62');
  await expect(inspector).toContainText('dBm');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  if (process.env.PR1_LANE10_SCREENSHOT) {
    await page.screenshot({ path: process.env.PR1_LANE10_SCREENSHOT, fullPage: true });
  }
});

test('displays hydraulic loops and parallel branch equipment without horizontal overflow at 1440x900', async ({ page, gateway }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const nowIso = new Date().toISOString();
  const baseAsset = gateway.assetModel.assets.find((asset: { assetType: string }) => asset.assetType === 'CHILLER');
  const chwpAsset = gateway.assetModel.assets.find((asset: { assetType: string }) => asset.assetType === 'CHILLED_WATER_PUMP');
  const cwpAsset = gateway.assetModel.assets.find((asset: { assetType: string }) => asset.assetType === 'COOLING_WATER_PUMP');
  const baseDevice = gateway.assetModel.devices.find((device: { deviceType: string }) => device.deviceType === 'PUMP_CONTROLLER');
  const basePoint = gateway.assetModel.telemetryPoints[0];
  const baseSnap = gateway.snapshots.items.find((item: { status: string }) => item.status === 'OK')?.snapshot;
  expect(baseAsset && chwpAsset && cwpAsset && baseDevice && basePoint && baseSnap).toBeTruthy();

  const valveAssetId = '018f3e00-3000-7000-8000-000000000091';
  const valveDeviceId = '018f3e00-4000-7000-8000-000000000091';
  const dpAssetId = '018f3e00-3000-7000-8000-000000000092';
  const dpDeviceId = '018f3e00-4000-7000-8000-000000000092';

  const nextAssets = gateway.assetModel.assets.map((asset: { id: string }) => {
    if (asset.id === baseAsset.id || asset.id === chwpAsset.id) return { ...asset, waterLoop: 'CHILLED_WATER', branchCode: 'CH-A' };
    if (asset.id === cwpAsset.id) return { ...asset, waterLoop: 'CONDENSER_WATER', branchCode: 'CW-A' };
    return asset;
  });
  nextAssets.push(
    { ...baseAsset, id: valveAssetId, code: 'mv-chw-a', displayName: 'CH-A 电动隔离阀', assetType: 'MOTORIZED_VALVE', waterLoop: 'CHILLED_WATER', branchCode: 'CH-A' },
    { ...baseAsset, id: dpAssetId, code: 'chw-dp-01', displayName: '冷冻总管压差传感器', assetType: 'DIFFERENTIAL_PRESSURE_SENSOR', waterLoop: 'CHILLED_WATER', branchCode: null },
  );

  const nextDevices = [
    ...gateway.assetModel.devices,
    { ...baseDevice, id: valveDeviceId, code: 'mv-chw-a', displayName: 'CH-A 电动隔离阀', deviceType: 'MOTORIZED_VALVE' },
    { ...baseDevice, id: dpDeviceId, code: 'chw-dp-01', displayName: '冷冻总管压差传感器', deviceType: 'DIFFERENTIAL_PRESSURE_SENSOR' },
  ];
  const nextPoints = [
    ...gateway.assetModel.telemetryPoints,
    { ...basePoint, id: '018f3e00-5000-7000-8000-000000000091', reportingDeviceId: valveDeviceId, pointCode: 'valve_open_state', sourceKey: 'valve.open_state', displayName: '阀门状态', pointType: 'STATE', valueType: 'STRING', unit: null, writable: false, status: 'ACTIVE' },
    { ...basePoint, id: '018f3e00-5000-7000-8000-000000000092', reportingDeviceId: valveDeviceId, pointCode: 'valve_position', sourceKey: 'valve.position_feedback', displayName: '阀门开度反馈', pointType: 'TELEMETRY', valueType: 'NUMBER', unit: '%', writable: false, status: 'ACTIVE' },
    { ...basePoint, id: '018f3e00-5000-7000-8000-000000000093', reportingDeviceId: dpDeviceId, pointCode: 'header_dp', sourceKey: 'dp_sensor.differential_pressure', displayName: '总管压差', pointType: 'TELEMETRY', valueType: 'NUMBER', unit: 'kPa', writable: false, status: 'ACTIVE' },
  ];
  const nextRelationships = [
    ...gateway.assetModel.relationships,
    { id: '018f3e00-6400-7000-8000-000000000091', tenantId: baseAsset.tenantId, siteId: baseAsset.siteId, fromType: 'DEVICE', fromId: valveDeviceId, toType: 'ASSET', toId: valveAssetId, role: 'PRIMARY_CONTROLLER', status: 'ACTIVE', validFrom: nowIso, validTo: null, revision: 1, createdAt: nowIso, updatedAt: nowIso },
    { id: '018f3e00-6400-7000-8000-000000000092', tenantId: baseAsset.tenantId, siteId: baseAsset.siteId, fromType: 'DEVICE', fromId: dpDeviceId, toType: 'ASSET', toId: dpAssetId, role: 'MEASURES', status: 'ACTIVE', validFrom: nowIso, validTo: null, revision: 1, createdAt: nowIso, updatedAt: nowIso },
    { id: '018f3e00-6600-7000-8000-000000000093', tenantId: baseAsset.tenantId, siteId: baseAsset.siteId, fromType: 'ASSET', fromId: valveAssetId, toType: 'ASSET', toId: baseAsset.id, role: 'ISOLATES', status: 'ACTIVE', validFrom: nowIso, validTo: null, revision: 1, createdAt: nowIso, updatedAt: nowIso },
  ];

  gateway.assetModel = {
    ...gateway.assetModel,
    assets: nextAssets,
    devices: nextDevices,
    telemetryPoints: nextPoints,
    relationships: nextRelationships,
    counts: { ...gateway.assetModel.counts, assets: nextAssets.length, deviceEndpoints: nextDevices.length, points: nextPoints.length },
  };
  const sampleValue = baseSnap.values[0];
  gateway.snapshots.items.push(
    {
      requestId: 'e2e-valve',
      deviceId: valveDeviceId,
      status: 'OK',
      snapshot: {
        ...baseSnap,
        deviceId: valveDeviceId,
        values: [
          { ...sampleValue, key: 'valve_open_state', value: 'OPEN', valueType: 'STRING', unit: null },
          { ...sampleValue, key: 'valve_position', value: 100, valueType: 'NUMBER', unit: '%' },
        ],
      },
    },
    {
      requestId: 'e2e-dp',
      deviceId: dpDeviceId,
      status: 'OK',
      snapshot: {
        ...baseSnap,
        deviceId: dpDeviceId,
        values: [{ ...sampleValue, key: 'header_dp', value: 86.4, valueType: 'NUMBER', unit: 'kPa' }],
      },
    },
  );

  await page.goto(`/operations/realtime?site=${SITE_ID}`);
  await expect(page.getByRole('region', { name: '冷站流程' })).toContainText(/压差\s*86\.4/);

  const branches = page.getByRole('region', { name: '水力并联支路' });
  await expect(branches).toBeVisible();
  await expect(branches).toContainText('支路 CH-A');
  await expect(branches).toContainText('冷冻水环路');
  await expect(branches).toContainText('CH-A 电动隔离阀');
  await expect(branches).toContainText('全开');
  await expect(branches).toContainText('支路 CW-A');
  await expect(branches).toContainText('冷却水环路');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('delayed site discovery waits before mounting router without throwing SITE_DISCOVERY_UNAVAILABLE', async ({ page }) => {
  await page.route('**/api/v1/sites*', async (route) => {
    await new Promise<void>((resolveDelay) => {
      setTimeout(resolveDelay, 250);
    });
    await route.fallback();
  });

  await page.goto(`/operations/realtime?site=${SITE_ID}`);
  await expect(page.getByRole('region', { name: '冷站流程' })).toBeVisible();
  await expect(page.getByRole('link', { name: /主要设备/ })).toBeVisible();
});

test('renders 2D hydraulic schematic with live loop readings, inspector sheet, and zero-flow anomaly cue', async ({ page, gateway }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/operations/realtime?site=${SITE_ID}`);

  const schematic = page.getByRole('region', { name: '冷站流程' });
  await expect(schematic).toBeVisible();
  for (const name of [/^CT-01，/, /^CWP-01，/, /^CHILLER-01，/, /^CHWP-01，/]) {
    await expect(schematic.getByRole('button', { name })).toBeVisible();
  }
  await expect(schematic).toContainText('室内温湿度');
  await expect(schematic.locator('[title="ZONE-SENSOR-01"]')).toBeVisible();
  await expect(schematic).toContainText(/供水\s*7\s*°C/);
  await expect(schematic).toContainText('12.6');
  await expect(schematic).toContainText('132');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await schematic.getByRole('button', { name: /CHILLER-01/ }).click();
  await expect(page).toHaveURL(/inspect=018f3e00-4000-7000-8000-000000000001/);
  const inspector = page.getByRole('dialog');
  await expect(inspector).toContainText('CHILLER-01');
  await inspector.getByRole('button', { name: '关闭' }).click();
  await expect(inspector).toHaveCount(0);
  await expect(page).not.toHaveURL(/inspect=/);

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(schematic).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  const btuSnap = gateway.snapshots.items.find((item: { deviceId: string }) => item.deviceId === '018f3e00-4000-7000-8000-000000000006');
  expect(btuSnap).toBeTruthy();
  const flowPoint = btuSnap.snapshot.values.find((entry: { key: string }) => entry.key === 'flow_rate');
  expect(flowPoint).toBeTruthy();
  flowPoint.value = 0;

  await page.reload();
  await expect(page.locator('[data-slot="page-status"]')).toContainText('冷冻水泵运行但流量接近零');
});

test('hovering the realtime trend chart formats numeric timestamps without crashing the page', async ({ page, gateway }) => {
  gateway.aggregateHandler = (query) => {
    if (query.granularity !== 'QUARTER_HOUR' || !query.keys.includes('active_power')) return undefined;
    const fromMs = Date.parse(query.from);
    const quarterMs = 15 * 60_000;
    const buckets = Array.from({ length: 24 }, (_, index) => ({
      telemetryKey: 'active_power',
      pointId: '01910000-0000-7000-8000-000000000035',
      pointRevision: 1,
      pointType: 'TELEMETRY',
      unit: 'kW',
      periodStart: new Date(fromMs + index * quarterMs).toISOString(),
      periodEnd: new Date(fromMs + (index + 1) * quarterMs).toISOString(),
      quality: { good: 60, partial: 0, estimated: 0, stale: 0, invalid: 0 },
      completeness: 1,
      gauge: { average: 210 + index, minimum: 200, maximum: 240, first: 210, last: 215, sampleCount: 60 },
    }));
    return {
      body: {
        schemaVersion: 1,
        tenantId: '018f3d00-0000-7000-8000-000000000001',
        siteId: SITE_ID,
        deviceId: query.deviceId,
        buckets,
        metadata: {
          requestedFrom: query.from,
          requestedTo: query.to,
          granularity: 'QUARTER_HOUR',
          timezone: query.timezone,
          qualityPolicy: query.qualityPolicy,
          projectionWatermark: query.to,
          returnedBuckets: buckets.length,
        },
      },
    };
  };

  await page.goto(`/operations/realtime?site=${SITE_ID}`);
  const plant = page.getByRole('region', { name: '制冷量与功率' });
  const chart = plant.locator('[data-slot="composed-chart"]');
  await expect(chart.locator('path.recharts-area-curve').first()).toBeVisible();

  const surface = chart.locator('.recharts-wrapper');
  await surface.scrollIntoViewIfNeeded();
  const box = await surface.boundingBox();
  expect(box).toBeTruthy();
  const tooltip = chart.locator('.recharts-tooltip-wrapper');
  for (const ratio of [0.25, 0.5, 0.75]) {
    await page.mouse.move(box!.x + box!.width * ratio, box!.y + box!.height * 0.5, { steps: 3 });
  }
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText(/\b\d{2}:\d{2}\b/);
  await expect(tooltip).toContainText('冷站总功率');
  await expect(page.getByText('页面暂时无法显示')).toHaveCount(0);
});

test('deduplicates dual-bound chiller assets and excludes PROVISIONAL_READINGS headers across realtime, overview, and device pages', async ({ page, gateway }) => {
  gateway.optimization = JSON.parse(readFileSync(new URL('./fixtures/optimization-latest.json', import.meta.url), 'utf8'));
  await page.setViewportSize({ width: 1440, height: 900 });
  const nowIso = new Date().toISOString();
  const chillerAsset = gateway.assetModel.assets.find((asset: { assetType: string }) => asset.assetType === 'CHILLER');
  const templateDevice = gateway.assetModel.devices.find((device: { deviceType: string }) => device.deviceType === 'CHILLER_CONTROLLER');
  const basePoint = gateway.assetModel.telemetryPoints[0];
  const baseSnap = gateway.snapshots.items.find((item: { status: string }) => item.status === 'OK')?.snapshot;
  expect(chillerAsset && templateDevice && basePoint && baseSnap).toBeTruthy();

  const ctrlChillerId = '018f3e00-4000-7000-8000-000000000095';
  const provTowerId = '018f3e00-4000-7000-8000-000000000096';
  const provChwpId = '018f3e00-4000-7000-8000-000000000097';

  const nextDevices = [
    ...gateway.assetModel.devices,
    { ...templateDevice, id: ctrlChillerId, code: 'ctrl-chiller-a', displayName: '1# 螺杆主机控制器', deviceType: 'CHILLER_CONTROLLER' },
    { ...templateDevice, id: provTowerId, code: 'cooling-tower', displayName: '冷却塔（总管代理）', deviceType: 'PROVISIONAL_READINGS' },
    { ...templateDevice, id: provChwpId, code: 'chwp-main', displayName: '冷冻水泵（总管）', deviceType: 'PROVISIONAL_READINGS' },
  ];
  const nextPoints = [
    ...gateway.assetModel.telemetryPoints,
    { ...basePoint, id: '018f3e00-5000-7000-8000-000000000095', reportingDeviceId: ctrlChillerId, pointCode: 'run_state', sourceKey: 'run_state', displayName: '1# 主机运行状态', pointType: 'STATE', valueType: 'STRING', unit: null, writable: false, status: 'ACTIVE' },
    { ...basePoint, id: '018f3e00-5000-7000-8000-000000000096', reportingDeviceId: provTowerId, pointCode: 'leaving_temp', sourceKey: 'cooling_tower.leaving_water_temperature', displayName: '冷却塔出水温度', pointType: 'TELEMETRY', valueType: 'NUMBER', unit: 'Cel', writable: false, status: 'ACTIVE' },
    { ...basePoint, id: '018f3e00-5000-7000-8000-000000000097', reportingDeviceId: provChwpId, pointCode: 'run_state', sourceKey: 'chwp.run_state', displayName: '运行状态', pointType: 'STATE', valueType: 'STRING', unit: null, writable: false, status: 'ACTIVE' },
    { ...basePoint, id: '018f3e00-5000-7000-8000-000000000098', reportingDeviceId: provChwpId, pointCode: 'flow_rate', sourceKey: 'chwp.flow_rate', displayName: '冷冻水流量', pointType: 'TELEMETRY', valueType: 'NUMBER', unit: 'm3/h', writable: false, status: 'ACTIVE' },
  ];
  const nextRelationships = [
    ...gateway.assetModel.relationships,
    { id: '018f3e00-6400-7000-8000-000000000095', tenantId: chillerAsset.tenantId, siteId: chillerAsset.siteId, fromType: 'DEVICE', fromId: ctrlChillerId, toType: 'ASSET', toId: chillerAsset.id, role: 'PRIMARY_CONTROLLER', status: 'ACTIVE', validFrom: nowIso, validTo: null, revision: 1, createdAt: nowIso, updatedAt: nowIso },
  ];
  gateway.assetModel = {
    ...gateway.assetModel,
    devices: nextDevices,
    telemetryPoints: nextPoints,
    relationships: nextRelationships,
    counts: { ...gateway.assetModel.counts, deviceEndpoints: nextDevices.length, points: nextPoints.length },
  };
  const sampleVal = baseSnap.values[0];
  gateway.snapshots.items.push(
    { requestId: 'e2e-ctrl-ch', deviceId: ctrlChillerId, status: 'OK', snapshot: { ...baseSnap, deviceId: ctrlChillerId, values: [{ ...sampleVal, key: 'run_state', value: 'RUNNING', valueType: 'STRING', unit: null }] } },
    { requestId: 'e2e-prov-ct', deviceId: provTowerId, status: 'OK', snapshot: { ...baseSnap, deviceId: provTowerId, values: [{ ...sampleVal, key: 'leaving_temp', value: 23.7, valueType: 'NUMBER', unit: 'Cel' }] } },
    { requestId: 'e2e-prov-chwp', deviceId: provChwpId, status: 'OK', snapshot: { ...baseSnap, deviceId: provChwpId, values: [{ ...sampleVal, key: 'run_state', value: 'RUNNING', valueType: 'STRING', unit: null }, { ...sampleVal, key: 'flow_rate', value: 132, valueType: 'NUMBER', unit: 'm3/h' }] } },
  );

  // 1. Realtime hydraulic schematic: CHILLER-01 appears once, no provisional pump/tower cards.
  await page.goto(`/operations/realtime?site=${SITE_ID}`);
  await expect(page.getByRole('link', { name: /主要设备 4 \/ 4 运行/ })).toBeVisible();
  const schematic = page.getByRole('region', { name: '冷站流程' });
  await expect(schematic).toBeVisible();
  await expect(schematic.getByRole('button', { name: /CHILLER-01/ })).toHaveCount(1);
  await expect(schematic.getByRole('button', { name: /冷却塔（总管代理）/ })).toHaveCount(0);
  await expect(schematic.getByRole('button', { name: /冷冻水泵（总管）/ })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await schematic.getByRole('button', { name: /CHILLER-01/ }).click();
  const inspector = page.getByRole('dialog');
  await expect(inspector.getByRole('region', { name: '接入设备' })).toContainText('1# 螺杆主机控制器');
  await expect(inspector).toContainText('12 个点位');

  // 2. Overview numbers: 4 physical machines running out of 4, while online count reflects all 11 endpoints.
  await page.goto(`/overview?site=${SITE_ID}`);
  const overviewNumbers = page.locator('[data-slot="page-metrics"]');
  await expect(overviewNumbers).toContainText('主要设备运行4 / 4');
  await expect(overviewNumbers).toContainText('11 / 11 在线');
  await expect(page.getByRole('region', { name: '冷站此刻' }).getByRole('group', { name: /^冷水机组 1 台运行，共 1 台$/ })).toBeVisible();

  // 3. Devices page: one CHILLER-01 entry whose file lists its 2 bound devices.
  await page.goto(`/operations/systems-devices?site=${SITE_ID}`);
  const directory = page.getByRole('navigation', { name: '设备目录' });
  await expect(directory.getByRole('link', { name: /CHILLER-01/ })).toHaveCount(1);
  await directory.getByRole('link', { name: /CHILLER-01/ }).click();
  await expect(page.getByRole('article', { name: 'CHILLER-01' }).getByRole('list', { name: '接入设备' }).getByRole('listitem')).toHaveCount(2);
});
