import { SITE_ID, principal } from './gateway';
import { captureVerifyScreenshot, expect, test } from './test';

const SONGYAXUAN_ID = '01a14000-1000-7000-8000-000000000001';

function buildSecondSite() {
  return {
    id: SONGYAXUAN_ID,
    tenantId: principal.context.tenantId,
    code: 'songyaxuan',
    displayName: '松雅轩',
    timezone: 'Asia/Shanghai',
    status: 'ACTIVE',
    revision: 1,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    floorAreaM2: 18000,
    climateZone: 'HOT_SUMMER_COLD_WINTER',
  };
}

function makePrincipal(options: { isAdmin: boolean; defaultSiteId?: string }) {
  const baseCaps = (principal.authorization.capabilities as string[]).filter((cap) => cap !== 'iam.admin');
  return {
    ...principal,
    principal: {
      ...principal.principal,
      roles: options.isAdmin ? ['admin'] : ['operator'],
    },
    context: {
      ...principal.context,
      ...(options.defaultSiteId ? { defaultSiteId: options.defaultSiteId } : {}),
    },
    authorization: {
      ...principal.authorization,
      capabilities: options.isAdmin ? [...baseCaps, 'iam.admin'] : baseCaps,
    },
  };
}

test('fresh session automatically lands on the tenant defaultSiteId instead of the first site', async ({ page, gateway }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const songyaxuan = buildSecondSite();
  gateway.sites = [gateway.sites[0]!, songyaxuan];
  gateway.principalOverride = makePrincipal({ isAdmin: false, defaultSiteId: SONGYAXUAN_ID });

  // Serve overview queries for the second site locally so Gateway unexpected checks stay clean.
  await page.route(`**/api/v1/sites/${SONGYAXUAN_ID}`, (route) => route.fulfill({ json: songyaxuan }));
  await page.route(`**/api/v1/sites/${SONGYAXUAN_ID}/operating-schedule`, (route) =>
    route.fulfill({ status: 404, json: { code: 'RESOURCE_NOT_FOUND', title: 'Not found', status: 404, detail: '', instance: '', type: 'about:blank', traceId: '0'.repeat(32), retryable: false } }),
  );
  await page.route(`**/api/v1/sites/${SONGYAXUAN_ID}/operating-exceptions*`, (route) => route.fulfill({ json: { items: [] } }));
  await page.route(`**/api/v1/sites/${SONGYAXUAN_ID}/gateways*`, (route) => route.fulfill({ json: { items: [], nextCursor: null, hasMore: false } }));
  await page.route(`**/api/v1/sites/${SONGYAXUAN_ID}/optimization/**`, (route) =>
    route.fulfill({ status: 404, json: { code: 'RESOURCE_NOT_FOUND', title: 'Not found', status: 404, detail: '', instance: '', type: 'about:blank', traceId: '0'.repeat(32), retryable: false } }),
  );
  await page.route(`**/api/v1/sites/${SONGYAXUAN_ID}/reports/**`, (route) => route.fulfill({ json: { items: [] } }));
  await page.route(`**/api/v1/sites/${SONGYAXUAN_ID}/savings/measures*`, (route) => route.fulfill({ json: { items: [] } }));
  await page.route(`**/api/v1/sites/${SONGYAXUAN_ID}/savings/summary*`, (route) =>
    route.fulfill({ status: 404, json: { code: 'RESOURCE_NOT_FOUND', title: 'Not found', status: 404, detail: '', instance: '', type: 'about:blank', traceId: '0'.repeat(32), retryable: false } }),
  );
  await page.route(`**/api/v1/sites/${SONGYAXUAN_ID}/tariff*`, (route) =>
    route.fulfill({ status: 404, json: { code: 'RESOURCE_NOT_FOUND', title: 'Not found', status: 404, detail: '', instance: '', type: 'about:blank', traceId: '0'.repeat(32), retryable: false } }),
  );
  await page.route(`**/api/v1/sites/${SONGYAXUAN_ID}/control-state`, (route) =>
    route.fulfill({ status: 404, json: { code: 'RESOURCE_NOT_FOUND', title: 'Not found', status: 404, detail: '', instance: '', type: 'about:blank', traceId: '0'.repeat(32), retryable: false } }),
  );
  await page.route(`**/api/v1/sites/${SONGYAXUAN_ID}/data-gaps`, (route) => route.fulfill({ json: { items: [] } }));
  await page.route(`**/api/v1/sites/${SONGYAXUAN_ID}/work-orders*`, (route) => route.fulfill({ json: { items: [], nextCursor: null, hasMore: false } }));
  await page.route(`**/api/v1/sites/${SONGYAXUAN_ID}/fdd/findings*`, (route) => route.fulfill({ json: { items: [], nextCursor: null, hasMore: false } }));
  await page.route('**/api/v1/telemetry/snapshots:batch', (route) => route.fulfill({ json: { snapshots: [] } }));
  await page.route('**/api/v1/telemetry/query/energy-series', (route) => route.fulfill({ json: { points: [] } }));
  await page.route('**/api/v1/analytics/energy-series', (route) => route.fulfill({ json: { points: [] } }));
  await page.route('**/api/v1/alarms*', (route) => route.fulfill({ json: { items: [], nextCursor: null, hasMore: false } }));

  await page.goto('/');
  await expect(page).toHaveURL(new RegExp(`/overview\\?site=${SONGYAXUAN_ID}`));
  await expect(page.getByTestId('real-shell-site')).toHaveText('松雅轩');
});

test('administrator sets and clears the organization default site in System Management across light and dark themes', async ({ page, gateway }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const songyaxuan = buildSecondSite();
  gateway.sites = [gateway.sites[0]!, songyaxuan];
  gateway.principalOverride = makePrincipal({ isAdmin: true });

  await page.goto('/system?tab=site');
  const table = page.getByRole('table', { name: '授权站点' });
  const songyaxuanRow = table.getByRole('row', { name: /松雅轩/ });
  const centralRow = table.getByRole('row', { name: /中央机房/ });

  await expect(songyaxuanRow.getByRole('button', { name: '设为默认', exact: true })).toBeVisible();
  await expect(centralRow.getByRole('button', { name: '设为默认', exact: true })).toBeVisible();

  await songyaxuanRow.getByRole('button', { name: '设为默认', exact: true }).click();
  await expect(songyaxuanRow.locator('[data-slot="badge"]', { hasText: '默认' })).toBeVisible();
  await expect(songyaxuanRow.getByRole('button', { name: '取消默认', exact: true })).toBeVisible();
  await expect(centralRow.getByRole('button', { name: '设为默认', exact: true })).toBeVisible();

  const setWrite = gateway.writes.find((write) => write.method === 'PUT' && write.path === '/api/v1/iam/tenant/default-site');
  expect(setWrite?.body).toEqual({ siteId: SONGYAXUAN_ID });
  expect(setWrite?.csrfToken).toBe(principal.session.csrfToken);

  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('light');
  await captureVerifyScreenshot(page, 'default-site/system-sites-light.png');

  // ScopeSwitcher dropdown also marks the default site cleanly.
  await page.getByRole('combobox', { name: /切换站点/ }).click();
  const songyaxuanOption = page.getByRole('option', { name: /松雅轩/ });
  await expect(songyaxuanOption).toContainText('默认');
  await captureVerifyScreenshot(page, 'default-site/scope-switcher-light.png');
  await page.keyboard.press('Escape');

  // Switch to dark mode at 1440px and verify layout & contrast.
  await page.getByRole('radiogroup', { name: '外观' }).getByRole('radio', { name: '深色' }).click();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('dark');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await captureVerifyScreenshot(page, 'default-site/system-sites-dark.png');

  // Clear default site.
  await songyaxuanRow.getByRole('button', { name: '取消默认', exact: true }).click();
  await expect(songyaxuanRow.locator('[data-slot="badge"]', { hasText: '默认' })).toHaveCount(0);
  await expect(songyaxuanRow.getByRole('button', { name: '设为默认', exact: true })).toBeVisible();
  const clearWrite = [...gateway.writes].reverse().find((write) => write.method === 'PUT' && write.path === '/api/v1/iam/tenant/default-site');
  expect(clearWrite?.body).toEqual({ siteId: null });
});

test('non-admin sees the default badge read-only without edit controls', async ({ page, gateway }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const songyaxuan = buildSecondSite();
  gateway.sites = [gateway.sites[0]!, songyaxuan];
  gateway.principalOverride = makePrincipal({ isAdmin: false, defaultSiteId: SONGYAXUAN_ID });

  await page.goto('/system?tab=site');
  const table = page.getByRole('table', { name: '授权站点' });
  await expect(table.getByRole('row', { name: /松雅轩/ }).locator('[data-slot="badge"]', { hasText: '默认' })).toBeVisible();
  await expect(table.getByRole('row', { name: /中央机房/ }).locator('[data-slot="badge"]', { hasText: '默认' })).toHaveCount(0);
  await expect(table.getByRole('button', { name: '设为默认' })).toHaveCount(0);
  await expect(table.getByRole('button', { name: '取消默认' })).toHaveCount(0);
  expect(SITE_ID).not.toBe(SONGYAXUAN_ID);
});
