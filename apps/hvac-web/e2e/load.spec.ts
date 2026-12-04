import { readFileSync } from 'node:fs';
import { SITE_ID } from './gateway';
import { captureVerifyScreenshot, expect, test } from './test';

const { recordedAt } = JSON.parse(readFileSync(new URL('./fixtures/demand-quarter-hours.json', import.meta.url), 'utf8'));

test('the load tab of energy analysis answers whether the rest of today or tomorrow will pass the month\'s highest: when, by how much, and where to act', async ({ page, gateway }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(recordedAt));
  gateway.forecastOrigin = recordedAt;
  // The old address lands on the tab.
  await page.goto(`/energy-analysis/load?site=${SITE_ID}`);
  await expect(page).toHaveURL(/\/energy-analysis\/consumption\?.*metric=load/);
  await expect(page.getByRole('tab', { name: /用电负荷/ })).toHaveAttribute('aria-selected', 'true');
  // Load always reads today, tomorrow and this month, so the period control steps aside.
  await expect(page.getByLabel('统计期间')).toHaveCount(0);

  // The Tariff bills peak-period demand, so the status names the highest billed hour above the line, not the
  // higher valley-period one at 22:30.
  const status = page.locator('[data-slot=page-status]');
  await expect(status).toContainText('明天 20:00–21:00 预计 255.4 kW，超过本月最高 8.2 kW，峰时段按需量计费');
  await expect(status.getByRole('link', { name: '前往运行计划' })).toHaveAttribute('href', /\/operations\/schedules\?.*date=2026-10-12/);

  // The quarter-hour still running is current load, not a peak.
  await expect(page.getByRole('tab', { name: /用电负荷/ })).toContainText('247.2kW当前 22:30–22:45 统计中');
  const metrics = page.locator('dl[aria-label=负荷最高]');
  await expect(metrics).toContainText('今日最高247.2kW21:45 · 负荷率 97%');
  await expect(metrics).toContainText('本月最高247.2kW10/11 21:45 · 平时段');
  await expect(metrics).toContainText('明天最高（预测）256.0kW22:30 · 谷时段 · 高于本月最高 8.8 kW');
  await expect(page.getByText('预测按近 7 天同时段')).toBeVisible();

  // Metered load and yesterday's under it, the forecast after now.
  const curve = page.getByRole('region', { name: '负荷曲线' });
  await expect(curve.locator('.recharts-line')).toHaveCount(2);
  await expect(curve.locator('.recharts-area')).toHaveCount(2);

  // The recorded forecast hovers at the month's highest all day: the list keeps to the six highest hours.
  const near = page.getByRole('region', { name: '接近本月最高的时段' });
  await expect(near).toContainText(/共 \d+ 小时，列出最高的 6 小时/);
  const rows = near.getByRole('table', { name: '接近本月最高的时段' }).getByRole('row');
  await expect(rows).toHaveCount(7);
  await expect(rows.nth(1)).toContainText('明天 22:00–23:00');
  await expect(near.getByRole('row', { name: /明天 20:00–21:00/ })).toContainText('高 8.2 kW');
  await expect(near.getByRole('link', { name: '前往运行计划' })).toHaveCount(1);

  await expect(page.getByRole('region', { name: '本月每日最高' })).toContainText('本月最高 247.2 kW · 出现在 10/11 21:45');
  await captureVerifyScreenshot(page, 'load-redesign/load-1440.png');

  const reads = gateway.writes.filter((write) => write.path === '/api/v1/telemetry/device-series:aggregate');
  expect(reads.map((read) => [read.body!.from, read.body!.granularity])).toEqual([
    ['2026-09-30T16:00:00.000Z', 'QUARTER_HOUR'],
    ['2026-10-10T16:00:00.000Z', 'QUARTER_HOUR'],
  ]);
});

test('without a Tariff every hour counts, and a forecast far above anything metered still fits the page', async ({ page, gateway }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.clock.setFixedTime(new Date(recordedAt));
  gateway.forecastOrigin = recordedAt;
  gateway.forecastScale = 50;
  gateway.tariff = null;
  await page.goto(`/energy-analysis/consumption?site=${SITE_ID}&metric=load`);

  // No price periods: the highest forecast hour is the one named, with no billing note.
  const status = page.locator('[data-slot=page-status]');
  await expect(status).toContainText(/明天 22:00–23:00 预计 12,\d{3}\.\d kW，超过本月最高 12,\d{3}\.\d kW前往运行计划/);
  await expect(page.locator('dl[aria-label=负荷最高]')).toContainText(/明天最高（预测）12,\d{3}\.\dkW/);
  const near = page.getByRole('table', { name: '接近本月最高的时段' });
  await expect(near.getByRole('row')).toHaveCount(7);
  await expect(near.getByRole('cell', { name: '—' }).first()).toBeVisible();
  // Nothing pushes the page wider than the window.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  await captureVerifyScreenshot(page, 'load-redesign/load-1280-extreme.png');
});
