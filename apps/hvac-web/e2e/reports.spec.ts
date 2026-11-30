import { readFileSync } from 'node:fs';
import { SITE_ID } from './gateway';
import { expect, test } from './test';

test('a month\'s report sums energy, priced cost and operations from their owners', async ({ page, gateway }) => {
  await page.goto(`/reports?site=${SITE_ID}`);

  const report = page.getByRole('article', { name: /能源报告/ });
  await expect(report).toContainText('空调用电919kWh');
  // 100 kWh of the month has no Tariff period, so like an archived month it carries no energy cost.
  await expect(report).toContainText('月内有时段没有电价，未计');
  await expect(report).toContainText('有 100 kWh 没有电价，电度电费未计');
  await expect(report).toContainText('两部制分时电价');
  await expect(report.getByRole('heading', { name: '运行与维护' })).toBeVisible();
  await expect(report.getByRole('heading', { name: '节能成效' })).toBeVisible();
  await expect(report).toContainText('本月没有实施中的节能措施。');

  // The month runs from the Site's midnight on the 1st; its days come priced, so nothing is read by hour.
  const reads = gateway.writes.filter((write) => write.path === '/api/v1/analytics/energy-series');
  expect(reads.map((read) => read.body?.granularity).sort()).toEqual(['day', 'day', 'day', 'day']);
  expect(reads.find((read) => read.body?.energyType === 'electricity')?.body?.from).toMatch(/-(0[1-9]|[12]\d|3[01])T16:00:00\.000Z$/);

  await page.getByRole('combobox', { name: '报告月份' }).click();
  await page.getByRole('option').nth(1).click();
  await expect(page).toHaveURL(/month=\d{4}-\d{2}/);
  await expect(page.getByText('已结月')).toBeVisible();
});

const september = JSON.parse(readFileSync(new URL('./fixtures/report-snapshot-2026-09.json', import.meta.url), 'utf8'));

test('a closed month with a snapshot reads from it, and says what was not archived', async ({ page, gateway }) => {
  gateway.reportSnapshots = [september];
  await page.goto(`/reports?site=${SITE_ID}&month=2026-09`);

  const report = page.getByRole('article', { name: /能源报告/ });
  await expect(report).toContainText('已存档');
  await expect(report).toContainText('覆盖 16 / 30 天');
  await expect(report).toContainText('空调用电72,697kWh上月未存档');
  await expect(report).toContainText('峰时段电度电费29,820 kWh1.20 元/kWh');
  await expect(report).toContainText('¥35,784');
  await expect(report).toContainText(/用电最多的一天[\d,]+kWh9\/16 周三/);
  await expect(report.getByText('未存档，按当前记录现算').first()).toBeVisible();

  // The archived month's energy is the snapshot's, not read again from the series.
  expect(gateway.writes.filter((write) => write.path === '/api/v1/analytics/energy-series')).toHaveLength(0);
});

test('the year lists each month from its snapshot or the live series', async ({ page, gateway }) => {
  gateway.reportSnapshots = [september];
  await page.goto(`/reports?site=${SITE_ID}&view=year&year=2026`);

  const report = page.getByRole('article', { name: '2026 年能源报告' });
  await expect(report).toContainText('1 个月已存档');
  const months = report.getByRole('table', { name: '逐月明细' });
  await expect(months.getByRole('row', { name: /^9 月/ })).toContainText('已存档72.70 MWh209.46 MWh2.8860,259 元16 / 30 天');
  await expect(months.getByRole('row', { name: /^1 月/ })).toContainText('无数据');
});

test('an archived snapshot with P2 layered efficiency and condition anchors displays them cleanly', async ({ page, gateway }) => {
  const septemberWithP2 = {
    ...september,
    report: {
      ...september.report,
      layeredEfficiency: {
        plantCOP: 2.88,
        chillerCOP: 4.92,
        chilledPumpWTF: 24.6,
        coolingPumpWTF: 21.8,
        towerPowerShare: 0.052,
      },
      meterBalance: {
        status: 'BALANCED',
        siteKWh: 72696.83,
        submeterSumKWh: 71120.4,
        diffKWh: 1576.43,
        imbalanceRatio: 0.0217,
      },
      conditionAnchors: {
        meanWetBulbC: 24.3,
        meanDryBulbC: 28.9,
        meanLoadRatio: 0.642,
        aiClosedLoopShare: 0.785,
      },
    },
  };
  gateway.reportSnapshots = [septemberWithP2];
  await page.goto(`/reports?site=${SITE_ID}&month=2026-09`);

  const report = page.getByRole('article', { name: /能源报告/ });
  const anchors = report.getByLabel('能效分层与运行条件');
  await expect(anchors).toBeVisible();
  await expect(anchors).toContainText('冷机 COP');
  await expect(anchors).toContainText('4.92');
  await expect(anchors).toContainText('冷冻泵输送系数');
  await expect(anchors).toContainText('24.6');
  await expect(anchors).toContainText('冷却泵输送系数');
  await expect(anchors).toContainText('21.8');
  await expect(anchors).toContainText('冷却塔占比');
  await expect(anchors).toContainText('5.2%');
  await expect(anchors).toContainText('平均湿球温度');
  await expect(anchors).toContainText('24.3');
  await expect(anchors).toContainText('平均负荷率');
  await expect(anchors).toContainText('64.2%');
  await expect(anchors).toContainText('AI 闭环运行时长占比');
  await expect(anchors).toContainText('78.5%');
  await expect(anchors).toContainText('总电表与设备电表差额');
  await expect(anchors).toContainText('+1,576.4 kWh');
});

test('an empty month shows clear empty-month notice and chart empty state without errors', async ({ page, gateway }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => {
    pageErrors.push(error.message);
  });
  gateway.energySeriesHandler = (query) => ({
    body: {
      schemaVersion: 1,
      points: [],
      metadata: {
        requestedGranularity: query?.granularity ?? 'day',
        actualGranularity: query?.granularity ?? 'day',
        datasetRevision: 'local-development-v1:0',
        partial: true,
        qualitySummary: { valid: 0, suspect: 0, invalid: 0 },
      },
    },
  });

  await page.goto(`/reports?site=${SITE_ID}`);

  const report = page.getByRole('article', { name: /能源报告/ });
  await expect(report.getByTestId('report-empty-month-notice')).toContainText('所选月份暂无计量数据，待冷站表计读数接入后自动汇总。');
  await expect(report).toContainText('所选月份暂无日用电与能效计量数据');
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('switching to another site keeps that site selected after visiting benchmark and opening reports', async ({ page, gateway }) => {
  const secondSiteId = '018f3e00-2000-7000-8000-000000000002';
  gateway.addCrossSiteSample({
    id: secondSiteId,
    tenantId: '018f3d00-0000-7000-8000-000000000001',
    code: 'songyaxuan',
    displayName: '松雅轩',
    timezone: 'Asia/Shanghai',
    status: 'ACTIVE',
    revision: 1,
    createdAt: '2026-09-28T07:11:40.006Z',
    updatedAt: '2026-09-29T08:51:35.732Z',
    floorAreaM2: 18000,
    climateZone: 'HOT_SUMMER_COLD_WINTER',
  });

  await page.route(`**/api/v1/sites/${secondSiteId}**`, async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === `/api/v1/sites/${secondSiteId}/asset-model`) {
      await route.fallback();
      return;
    }
    if (pathname === `/api/v1/sites/${secondSiteId}/control-state`) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ controlMode: 'MONITOR_ONLY', updatedAt: '2026-10-10T00:00:00.000Z' }) });
      return;
    }
    if (pathname.endsWith('/tariff')) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ status: 404, code: 'RESOURCE_NOT_FOUND', title: 'Not found' }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [] }) });
  });

  await page.goto(`/overview?site=${secondSiteId}`);
  await expect(page.getByRole('combobox', { name: /当前站点：松雅轩/ })).toBeVisible();

  await page.getByRole('button', { name: '能源，展开', exact: true }).click();
  await page.getByRole('link', { name: '站点对标', exact: true }).click();
  await expect(page).toHaveURL(/\/benchmark$/);

  await page.getByRole('link', { name: '报告', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/reports\\?site=${secondSiteId}`));
  await expect(page.getByRole('combobox', { name: /当前站点：松雅轩/ })).toBeVisible();
});

test('malformed search parameters recover instead of crashing the route', async ({ page }) => {
  await page.goto(`/reports?site=${SITE_ID}&view=invalid&year=not-a-number`);

  await expect(page.getByRole('article', { name: /能源报告/ })).toBeVisible();
  await expect(page.getByText('Something went wrong!')).toHaveCount(0);
  await expect(page.getByTestId('real-route-unexpected-error')).toHaveCount(0);
});
