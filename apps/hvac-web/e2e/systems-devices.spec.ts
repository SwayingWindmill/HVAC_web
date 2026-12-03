import { SITE_ID } from './gateway';
import { captureVerifyScreenshot, expect, test } from './test';

test('a workspace opened without a Site carries the default Site in the URL', async ({ page }) => {
  await page.goto('/operations/systems-devices');
  await expect(page).toHaveURL(new RegExp(`[?&]site=${SITE_ID}`));
  await expect(page.getByRole('heading', { name: '设备', exact: true })).toBeVisible();
});

const directory = (page: import('@playwright/test').Page) => page.getByRole('navigation', { name: '设备目录' });

test('the directory lists every device and a pick opens its file, counting only observed points', async ({ page }) => {
  await page.goto(`/operations/systems-devices?site=${SITE_ID}`);
  await expect(page.getByRole('article')).toHaveCount(1);
  await directory(page).getByRole('link', { name: /CHILLER-01/ }).click();
  await expect(page).toHaveURL(/inspect=018f3e00-4000-7000-8000-000000000001/);
  const file = page.getByRole('article', { name: 'CHILLER-01' });
  await expect(file.getByRole('heading', { name: 'CHILLER-01' })).toBeVisible();
  await expect(file).toContainText('运行');
  // Command points are written, never observed; they must not count as missing data.
  await expect(file.getByRole('region', { name: '点位' })).toContainText('11 / 11 正常');
  await expect(directory(page).getByRole('region', { name: '室外环境' }).getByRole('link', { name: /WEATHER-STATION-01/ })).toBeVisible();
});

test('the device file shows its readings and the 24-hour trend without internal codes', async ({ page }) => {
  await page.goto(`/operations/systems-devices?site=${SITE_ID}&inspect=018f3e00-4000-7000-8000-000000000001`);
  const file = page.getByRole('article', { name: 'CHILLER-01' });
  await expect(file.getByRole('heading', { name: 'CHILLER-01' })).toBeVisible();
  await expect(file).toContainText('运行');
  await expect(file).not.toContainText('RUNNING');
  await expect(file).not.toContainText('启动冷水机');
  await expect(file.locator('.recharts-surface')).toBeVisible();
});

test('a work order created from a device names the device as its origin', async ({ page, gateway }) => {
  await page.goto(`/operations/systems-devices?site=${SITE_ID}&inspect=018f3e00-4000-7000-8000-000000000001`);
  const inspector = page.getByRole('article', { name: 'CHILLER-01' });
  await inspector.getByRole('button', { name: '创建工单' }).click();
  await page.getByLabel('标题').fill('CHILLER-01：冷凝器清洗');
  await page.getByLabel('说明').fill('冷凝器逼近温度偏高，安排清洗');
  await page.getByRole('dialog', { name: /创建工单/ }).getByRole('button', { name: '创建工单' }).click();

  await expect(inspector).toContainText('CHILLER-01：冷凝器清洗');
  const create = gateway.writes.find((write) => write.method === 'POST' && write.path.endsWith('/work-orders'));
  expect(create?.csrfToken).toBe('e2e-csrf-token');
  expect(create?.body?.sourceReferences).toEqual([{ domain: 'ASSET', resourceId: expect.any(String), relationship: 'ORIGIN' }]);
});

// #596: 解释 hands the assistant a question about the device in view.
test('分析原因 opens the assistant with a question about the device in view', async ({ page }) => {
  await page.goto(`/operations/systems-devices?site=${SITE_ID}&inspect=018f3e00-4000-7000-8000-000000000001`);
  await page.getByRole('article', { name: 'CHILLER-01' }).getByRole('button', { name: '分析原因' }).click();
  const panel = page.getByRole('complementary', { name: 'AI 助手' });
  await expect(panel.getByRole('textbox', { name: '向助手提问' })).toHaveValue('「CHILLER-01」最近 24 小时的运行情况如何？当前读数是否有异常？');
});

test('missing hourly buckets break the device inspector 24h curve instead of bridging across an outage', async ({ page, gateway }) => {
  gateway.aggregateHandler = (query) => {
    if (query.granularity !== 'HOUR' || query.deviceId !== '018f3e00-4000-7000-8000-000000000001') return undefined;
    const fromMs = Date.parse(query.from);
    const hourMs = 3_600_000;
    const key = query.keys[0];
    const indices = [0, 1, 2, 3, 8, 9, 10, 11];
    const buckets = indices.map((index) => ({
      telemetryKey: key,
      pointId: '01910000-0000-7000-8000-00000000001b',
      pointRevision: 1,
      pointType: 'TELEMETRY',
      unit: '°C',
      periodStart: new Date(fromMs + index * hourMs).toISOString(),
      periodEnd: new Date(fromMs + (index + 1) * hourMs).toISOString(),
      quality: { good: 60, partial: 0, estimated: 0, manual: 0, stale: 0, invalid: 0 },
      completeness: 1,
      gauge: { average: 7.0 + index * 0.1, minimum: 6.8, maximum: 7.6, first: 7.0, last: 7.1, sampleCount: 60 },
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
          granularity: 'HOUR',
          timezone: query.timezone,
          qualityPolicy: query.qualityPolicy,
          projectionWatermark: query.to,
          returnedBuckets: buckets.length,
        },
      },
    };
  };

  await page.goto(`/operations/systems-devices?site=${SITE_ID}&inspect=018f3e00-4000-7000-8000-000000000001`);
  const inspector = page.getByRole('article', { name: 'CHILLER-01' });
  const curve = inspector.locator('path.recharts-line-curve').first();
  await expect(curve).toBeVisible();
  const pathD = (await curve.getAttribute('d')) ?? '';
  expect(pathD.match(/M/g)?.length).toBe(2);
});

test('searching by tag narrows the directory and the device file shows its tag chips at 1440px in light and dark themes', async ({
  page,
  gateway,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  gateway.setDeviceTags('018f3e00-4000-7000-8000-000000000001', {
    vendor: 'carrier',
    criticality: 'tier1',
  });

  await page.goto(`/operations/systems-devices?site=${SITE_ID}`);
  await directory(page).getByRole('textbox', { name: '查找设备' }).fill('vendor:carrier');

  await expect(page).toHaveURL(/q=vendor%3Acarrier/);
  await expect(directory(page).getByRole('link', { name: /CHILLER-01/ })).toBeVisible();
  await expect(directory(page).getByRole('link', { name: /CHWP-01/ })).toHaveCount(0);

  await directory(page).getByRole('link', { name: /CHILLER-01/ }).click();
  const inspector = page.getByRole('article', { name: 'CHILLER-01' });
  await expect(inspector.getByLabel('设备标签')).toContainText('vendor:carrier');
  await expect(inspector.getByLabel('设备标签')).toContainText('criticality:tier1');
  await captureVerifyScreenshot(page, 'p1-web-governance/p1-ops-tags-light.png');

  await page.getByRole('radiogroup', { name: '外观' }).getByRole('radio', { name: '深色' }).click();
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme))
    .toBe('dark');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await captureVerifyScreenshot(page, 'p1-web-governance/p1-ops-tags-dark.png');
});
