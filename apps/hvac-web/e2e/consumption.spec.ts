import { readFileSync } from 'node:fs';
import { SITE_ID } from './gateway';
import { expect, test } from './test';

// The recording's hours are only complete once the clock has passed them, so the page runs at the moment it was recorded.
const recordedAt = JSON.parse(readFileSync(new URL('./fixtures/energy-series.json', import.meta.url), 'utf8')).electricity.metadata.dataWatermark;

test('energy consumption compares the period with the same span before it, per Site-local hour', async ({ page, gateway }) => {
  await page.clock.setFixedTime(new Date(recordedAt));
  await page.goto(`/energy-analysis/consumption?site=${SITE_ID}`);

  const energy = page.getByRole('region', { name: '期间用能' });
  await expect(energy.getByRole('tab', { name: /空调用电/ })).toContainText('918.9kWh');
  await expect(energy).toContainText('用电最高时段 11:00');
  await expect(energy.getByRole('tab', { name: /供冷量/ })).toContainText('3,198.5kWh');
  await expect(energy.getByRole('tab', { name: /综合能效/ })).toContainText('3.48COP');
  await energy.getByRole('tab', { name: /综合能效/ }).click();
  await expect(page).toHaveURL(/metric=cop/);
  await expect(energy).toContainText('COP波动范围 3.42 – 3.50 COP');
  await expect(page.getByTestId('energy-freshness')).toHaveText('数据 15:06');
  // Every hour was read, so there is no status row; the page stays quiet.
  await expect(page.getByTestId('consumption-incomplete-notice')).toHaveCount(0);

  // Beside the chart, the cost card. The owner prices each hour: 10:00 and 13:00 in peak periods, 11:00 and
  // 12:00 in a flat one, and 100 kWh of 13:00 that no Tariff period covers stays unpriced rather than free.
  await expect(energy.getByRole('tab', { name: /估算电费/ })).toHaveCount(0);
  const cost = page.getByRole('region', { name: '估算电费' });
  await expect(cost).toContainText('两部制分时电价');
  await expect(cost).toContainText('¥745');
  await expect(cost).toContainText('0.910 元/kWh');
  const periods = cost.getByRole('table', { name: '分时段电费' }).getByRole('row');
  await expect(periods.filter({ hasText: '峰' }).first()).toContainText('325 kWh');
  await expect(periods.filter({ hasText: '峰' }).first()).toContainText('¥390');
  await expect(periods.filter({ hasText: '平' }).first()).toContainText('494 kWh');
  await expect(periods.filter({ hasText: '平' }).first()).toContainText('¥356');
  await expect(cost).toContainText('有 100 kWh 落在电价未覆盖的时段，未计入电费');

  const details = page.getByRole('region', { name: '能耗明细' });
  // Switching a tab further down the page keeps the reader's place instead of jumping to the top.
  await details.scrollIntoViewIfNeeded();
  const scrolled = await page.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(0);
  await details.getByRole('tab', { name: '用电去向' }).click();
  await expect(page).toHaveURL(/view=flow/);
  // The tab's content may differ in height; a jump to the top would read 0.
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(scrolled - 40);

  // Newest first; each hour's energy also lands in its tariff period's column.
  await details.getByRole('tab', { name: '逐时明细' }).click();
  const rows = details.getByRole('table', { name: '逐时明细' }).getByRole('row');
  await expect(rows).toHaveCount(5);
  // The first cell carries the row's 分析原因 action.
  await expect(rows.last().getByRole('cell')).toHaveText(['10:00分析原因', '177.5', '177.5', '0.0%', '178', '—', '—', '607.1', '3.42']);

  // Today and the same hours yesterday, each as electricity (already priced) and cooling, plus the last
  // seven days' electricity for the hourly rhythm (the machines' split is read on its own, see below).
  await expect(page.getByRole('region', { name: '近 7 天用电节律' })).toBeVisible();
  const queries = gateway.writes.filter((write) => write.path === '/api/v1/analytics/energy-series' && !write.body?.breakdown);
  expect(queries.map((write) => write.body?.energyType).sort()).toEqual(['cooling', 'cooling', 'electricity', 'electricity', 'electricity']);
  for (const write of queries) {
    expect(write.body).toMatchObject({ siteId: SITE_ID, granularity: 'hour', timezone: 'Asia/Shanghai', qualityPolicy: 'VALID_ONLY' });
    // Both periods start at Site-local midnight (UTC+8), whatever the browser timezone.
    expect(write.body?.from).toMatch(/T16:00:00\.000Z$/);
    expect(write.csrfToken).toBeTruthy();
  }

  await page.getByRole('tab', { name: '本月' }).click();
  await expect(page).toHaveURL(/period=month/);
  await expect.poll(() => gateway.writes.filter((write) => write.body?.granularity === 'day' && !write.body?.breakdown).length).toBe(4);
});

const COOLING_TOWER = '018f3e00-4000-7000-8000-000000000004';

test('the same page splits the plant\'s electricity by machine from each one\'s own sub-meter', async ({ page, gateway }) => {
  await page.goto(`/energy-analysis/consumption?site=${SITE_ID}`);

  // The period's split by category, each against the same span before.
  const composition = page.getByRole('region', { name: '用电构成' });
  await expect(composition.getByRole('img', { name: '用电构成，合计 3,649 kWh' })).toBeVisible();
  await expect(composition.getByRole('row').filter({ hasText: '冷水机组' })).toContainText('1,852');
  await expect(composition.getByRole('row').filter({ hasText: '冷水机组' })).toContainText('50.7%');

  // The flow from the total meter to each machine lives in the detail tabs.
  await page.getByRole('region', { name: '能耗明细' }).getByRole('tab', { name: '用电去向' }).click();
  await expect(page).toHaveURL(/view=flow/);
  const flow = page.getByRole('region', { name: '用电去向' });
  await expect(flow).toContainText('空调总用电 3,649 kWh · 设备电表合计 3,601 kWh');
  await expect(flow.getByRole('region', { name: '能流' })).toContainText('未单独计量');

  // Beside the chart each layer's efficiency; under the split, whether the sub-meters add up to the total meter.
  const layered = page.getByRole('region', { name: '分层能效' });
  await expect(layered).toContainText('冷机 COP');
  await expect(layered).toContainText('冷冻泵输送系数');
  await expect(layered).toContainText('冷却泵输送系数');
  await expect(layered).toContainText('冷却塔电耗占比');
  const balance = page.getByRole('region', { name: '计量校核' });
  await expect(balance).toContainText('● 平衡');
  await expect(balance).toContainText('总电表 3,649 kWh');
  await expect(balance).toContainText('设备电表合计 3,601 kWh');
  await expect(balance).toContainText('+48 kWh（+1.3%）');

  const machines = flow.getByRole('table', { name: '设备用电' }).getByRole('row');
  await expect(machines.nth(1)).toContainText('CHILLER-01冷水机组1,852');
  await expect(machines.nth(1)).toContainText('50.7%');
  await expect(machines.last()).toContainText('未单独计量总电表减各设备电表48');

  await page.getByRole('region', { name: '能耗明细' }).getByRole('tab', { name: '分项趋势' }).click();
  await expect(page.getByRole('region', { name: '分项趋势' }).getByRole('img', { name: /^冷水机组每小时用电/ })).toBeVisible();

  // An hourly read of the total meter with each machine's sub-meter from the Site's midnight, and the same for yesterday; no power estimate.
  const reads = gateway.writes.filter((write) => write.path === '/api/v1/analytics/energy-series' && write.body?.breakdown === 'device');
  expect(reads).toHaveLength(2);
  for (const read of reads) {
    expect(read.body).toMatchObject({ energyType: 'electricity', granularity: 'hour', from: expect.stringMatching(/T16:00:00\.000Z$/) });
  }
  // The only raw telemetry read is the 用电负荷 tab's quarter-hour power of the total meter, never a per-machine estimate.
  expect(gateway.writes.filter((write) => write.path === '/api/v1/telemetry/device-series:aggregate' && write.body?.granularity !== 'QUARTER_HOUR')).toHaveLength(0);

  // A year is split by month too.
  await page.getByRole('tab', { name: '本年' }).click();
  await expect.poll(() => gateway.writes.filter((write) => write.body?.breakdown === 'device' && write.body?.granularity === 'month').length).toBe(2);
});

test('a machine without a sub-meter is shown unmetered and its energy stays unallocated', async ({ page, gateway }) => {
  gateway.unmeteredDeviceIds = [COOLING_TOWER];
  await page.goto(`/energy-analysis/consumption?site=${SITE_ID}&view=flow`);

  const machines = page.getByRole('table', { name: '设备用电' }).getByRole('row');
  await expect(machines.filter({ hasText: 'CT-01' })).toContainText('未接电表，用电计入未单独计量');
  await expect(machines.last()).toContainText('总电表减各设备电表224');

  await expect(page.getByRole('region', { name: '计量校核' })).toContainText('■ 未计量差额偏大');
  await expect(page.getByRole('region', { name: '分层能效' })).toContainText('未单独计量');
});

test('without a Tariff on its grid import, the Site energy is not priced', async ({ page, gateway }) => {
  gateway.tariff = null;
  await page.goto(`/energy-analysis/consumption?site=${SITE_ID}`);
  await expect(page.getByRole('region', { name: '估算电费' })).toContainText('站点未配置电价');
});

test('consumption detail tabs stay focused on operator energy views without counter cleaning audit', async ({ page }) => {
  await page.clock.setFixedTime(new Date(recordedAt));
  await page.goto(`/energy-analysis/consumption?site=${SITE_ID}`);

  const details = page.getByRole('region', { name: '能耗明细' });
  await expect(details.getByRole('tab', { name: '逐时明细' })).toBeVisible();
  await expect(details.getByRole('tab', { name: '用电去向' })).toBeVisible();
  await expect(details.getByRole('tab', { name: '分项趋势' })).toBeVisible();
  await expect(details.getByRole('tab', { name: '异常清洗留痕' })).toHaveCount(0);
});

test('empty period renders energy flow empty state without SVG NaN console errors', async ({ page, gateway }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  gateway.energySeriesHandler = (query) => ({
    body: {
      schemaVersion: 1,
      points: [],
      ...(query?.breakdown === 'device' ? { devices: [] } : {}),
      metadata: {
        requestedGranularity: query?.granularity ?? 'hour',
        actualGranularity: query?.granularity ?? 'hour',
        datasetRevision: 'local-development-v1:0',
        partial: true,
        qualitySummary: { valid: 0, suspect: 0, invalid: 0 },
      },
    },
  });

  await page.goto(`/energy-analysis/consumption?site=${SITE_ID}&view=flow`);

  const flow = page.getByRole('region', { name: '用电去向' });
  await expect(flow).toContainText('所选时段暂无设备用电流向数据');
  await expect(page.getByRole('region', { name: '用电构成' })).toContainText('所选时段暂无设备电表读数');
  const energy = page.getByRole('region', { name: '期间用能' });
  const copTab = energy.getByRole('tab', { name: /综合能效/ });
  await expect(copTab).toContainText('—');
  await expect(copTab).not.toContainText('--');
  const cost = page.getByRole('region', { name: '估算电费' });
  await expect(cost).toContainText('—');
  await expect(cost).not.toContainText('¥0');
  expect(consoleErrors.filter((entry) => entry.includes('NaN'))).toEqual([]);
});
