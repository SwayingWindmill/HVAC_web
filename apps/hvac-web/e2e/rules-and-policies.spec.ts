import { SITE_ID, principal } from './gateway';
import { expect, test } from './test';

// #1107: rules and limits are edited on one 配置 page, never on the duty pages.
test('规则与策略 lists every rule section with its state and opens each from the index', async ({ page, gateway }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  gateway.principalOverride = {
    ...principal,
    authorization: {
      ...principal.authorization,
      capabilities: [...new Set([...principal.authorization.capabilities, 'schedule.manage', 'device.read'])],
    },
  };

  await page.goto(`/overview?site=${SITE_ID}`);
  await page.getByRole('link', { name: '规则与策略' }).click();
  await expect(page).toHaveURL(/\/settings\/rules\?/);

  const index = page.getByRole('navigation', { name: '规则与策略分区' });
  await expect(index.getByRole('link')).toHaveText([/告警规则.*条规则生效/, /告警规则模板.*个跨站点模板/, /波形抓拍规则/, /优化与自动控制.*人工确认下发/]);
  await expect(index.getByRole('link').first()).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('table', { name: '正在生效的规则' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (process.env.RULES_SCREENSHOT) await page.screenshot({ path: process.env.RULES_SCREENSHOT });

  await index.getByRole('link', { name: /优化与自动控制/ }).click();
  await expect(page).toHaveURL(/section=optimization/);
  await expect(page.getByRole('region', { name: '分回路策略与拦截记录' })).toBeVisible();
  await expect(page.getByRole('region', { name: '自动控制授权' })).toBeVisible();
  if (process.env.RULES_OPT_SCREENSHOT) await page.screenshot({ path: process.env.RULES_OPT_SCREENSHOT });

  await index.getByRole('link', { name: /告警规则模板/ }).click();
  await expect(page.getByText('跨站点告警规则基准模板库')).toBeVisible();

  await index.getByRole('link', { name: /波形抓拍规则/ }).click();
  await expect(page).toHaveURL(/section=waveforms/);
});

test('old rule tabs on the duty pages forward to 规则与策略', async ({ page }) => {
  await page.goto(`/operations/alarms?site=${SITE_ID}&tab=rules`);
  await expect(page).toHaveURL(/\/settings\/rules\?site=/);
  await expect(page.getByRole('table', { name: '正在生效的规则' })).toBeVisible();

  await page.goto(`/operations/diagnostics?site=${SITE_ID}`);
  await page.getByRole('link', { name: '波形抓拍规则已移到 规则与策略' }).click();
  await expect(page).toHaveURL(/section=waveforms/);
});
