import { SITE_ID } from './gateway';
import { expect, test } from './test';

test('通知 lists what changed across alarms, work orders and commands, and marking all read empties the bell', async ({ page }) => {
  await page.goto(`/notifications?site=${SITE_ID}`);

  const feed = page.getByRole('region', { name: '通知列表' });
  const rows = feed.getByRole('listitem');
  await expect(rows.first()).toBeVisible();
  const unread = await rows.count();
  await expect(page.getByRole('button', { name: `通知，${unread} 条未读` })).toBeVisible();
  await expect(feed.getByRole('link', { name: /^未读，告警：冷冻水回水温度过低，.*开始$/ })).toBeVisible();

  await page.getByRole('radio', { name: '工单' }).click();
  await expect(page).toHaveURL(/source=work/);
  await expect(rows.filter({ hasNotText: '工单' })).toHaveCount(0);

  await page.getByRole('button', { name: '全部标为已读' }).click();
  await expect(feed.getByText('没有未读通知')).toBeVisible();
  await expect(page.getByRole('button', { name: '通知', exact: true })).toBeVisible();

  // Read items stay in 全部, without the unread mark.
  await feed.getByRole('button', { name: '查看全部通知' }).click();
  await expect(page).toHaveURL(/view=all/);
  await expect(rows.first()).toBeVisible();
  await expect(feed.getByRole('link', { name: /^未读，/ })).toHaveCount(0);
});

test('opening a notification goes to the page that owns it and reads only that item', async ({ page }) => {
  await page.goto(`/notifications?site=${SITE_ID}`);
  const feed = page.getByRole('region', { name: '通知列表' });
  const alarm = feed.getByRole('link', { name: /^未读，告警：冷冻水回水温度过低，.*开始$/ });
  await expect(alarm).toBeVisible();
  const before = await feed.getByRole('listitem').count();

  await alarm.click();
  await expect(page).toHaveURL(/\/operations\/alarms\?.*inspect=/);
  await expect(page.getByRole('region', { name: '告警详情' })).toContainText('冷冻水回水温度过低');

  await page.goBack();
  await expect(feed.getByRole('listitem')).toHaveCount(before - 1);
  await expect(page.getByRole('button', { name: `通知，${before - 1} 条未读` })).toBeVisible();
});
