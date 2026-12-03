import { SITE_ID } from './gateway';
import { expect, test } from './test';

test('sidebar opens 历史趋势 with every reading listed, a one-line answer, and Chinese labels', async ({ page }) => {
  await page.goto(`/operations/realtime?site=${SITE_ID}`);
  await page.getByRole('link', { name: '历史趋势' }).click();
  await expect(page).toHaveURL(/\/operations\/trends/);

  await expect(page.getByRole('heading', { name: '历史趋势' })).toBeVisible();
  const readings = page.getByRole('region', { name: '这段时间的读数' });
  await expect(readings).toBeVisible();
  await expect(readings.getByText('中央空调总功率').first()).toBeVisible();
  await expect(readings.getByText('供水温度').first()).toBeVisible();
  await expect(page.getByText('chiller leaving chilled water temperature')).toHaveCount(0);
  await expect(page.getByText(/超出正常范围|都在范围内|缺数据|请按曲线判断|出现故障/).first()).toBeVisible();
});

test('time range, interval, opening a reading and the yesterday comparison stay in the URL', async ({ page }) => {
  await page.goto(`/operations/trends?site=${SITE_ID}`);

  await page.getByRole('radiogroup', { name: '时间范围' }).getByRole('radio', { name: '1 小时' }).click();
  await expect(page).toHaveURL(/window=1h/);
  await expect(page.getByRole('combobox', { name: '时间间隔' })).toContainText('1 分钟');

  const readings = page.getByRole('region', { name: '这段时间的读数' });
  const opener = readings.getByRole('button', { name: /中央空调总功率/ }).first();
  await opener.click();
  await expect(opener).toHaveAttribute('aria-expanded', 'true');
  await expect(page).toHaveURL(/focus=/);

  await readings.getByRole('switch', { name: '对比昨日同时段' }).click();
  await expect(page).toHaveURL(/compare=prev/);

  await opener.click();
  await expect(opener).toHaveAttribute('aria-expanded', 'false');
  await expect(page).not.toHaveURL(/focus=/);
});

test('rows can be listed by device, and run states are drawn as blocks with a shared cursor', async ({ page }) => {
  await page.goto(`/operations/trends?site=${SITE_ID}&window=1h`);
  const readings = page.getByRole('region', { name: '这段时间的读数' });

  await readings.getByRole('radio', { name: '按设备' }).click();
  await expect(page).toHaveURL(/order=device/);
  await expect(readings.getByRole('region', { name: 'CHILLER-01' })).toBeVisible();

  const run = readings.locator('[data-state-kind="RUNNING"]').first();
  await expect(run).toBeVisible();
  await expect(readings.getByText('最新', { exact: true })).toBeVisible();
  await run.hover();
  await expect(readings.getByText('最新', { exact: true })).toHaveCount(0);
});

test('the strip above the readings steps the window earlier', async ({ page }) => {
  await page.goto(`/operations/trends?site=${SITE_ID}&window=1h`);
  const strip = page.getByRole('region', { name: '选择时段' });
  await expect(strip.getByRole('button', { name: '往后一段' })).toBeDisabled();
  await strip.getByRole('button', { name: '往前一段' }).click();
  await expect(page).toHaveURL(/window=custom/);
  await expect(strip.getByRole('button', { name: '往后一段' })).toBeEnabled();
});

test('alarms and commands sit on the time axis, collapse when close, and an alarm opens a work order with the trend window', async ({ page, gateway }) => {
  const nowMs = Date.now();
  const twentyMinAgo = new Date(nowMs - 20 * 60_000).toISOString();
  const nineteenMinAgo = new Date(nowMs - 19 * 60_000 - 30_000).toISOString();

  gateway.alarms[0].firstOccurredAt = twentyMinAgo;
  gateway.alarms[0].lastOccurredAt = twentyMinAgo;
  gateway.commands.push({
    schemaVersion: 1,
    commandId: 'ec61c2dc-2d2c-4933-8fb7-000000000099',
    siteId: SITE_ID,
    deviceId: '018f3e00-4000-7000-8000-000000000001',
    pointId: '01910000-0000-7000-8000-010000000011',
    capability: 'SETPOINT',
    status: 'SUCCEEDED',
    risk: 'LOW',
    approvalPolicy: 'NONE',
    approvalCount: 0,
    requiredApprovalCount: 0,
    parameters: { value: 7.5 },
    transitions: [{ toStatus: 'SUCCEEDED', reason: 'SUCCEEDED', actorType: 'PRINCIPAL', occurredAt: nineteenMinAgo, version: 1 }],
    createdAt: nineteenMinAgo,
    updatedAt: nineteenMinAgo,
  });

  await page.goto(`/operations/trends?site=${SITE_ID}&window=1h`);

  const rail = page.getByRole('region', { name: '事件时间轴' });
  await expect(rail).toBeVisible();
  const clusterBtn = rail.getByRole('button', { name: /2 条事件/ });
  await clusterBtn.click();

  const popover = page.getByRole('dialog');
  await expect(popover).toContainText('冷冻水回水温度过低');
  await expect(popover).toContainText('7.5');

  await popover.getByRole('button', { name: '创建工单' }).click();
  const woDialog = page.getByRole('dialog', { name: '由告警创建工单' });
  await expect(woDialog).toBeVisible();
  await expect(woDialog.getByLabel('说明')).toHaveValue(/趋势时段：/);
  await woDialog.getByRole('button', { name: '创建工单' }).click();
  await expect(woDialog).toBeHidden();

  const createWrite = gateway.writes.find((w) => w.method === 'POST' && w.path.endsWith('/work-orders'));
  expect(createWrite?.body).toMatchObject({
    sourceReferences: [{ domain: 'ALARM', resourceId: gateway.alarms[0].alarmId, relationship: 'ORIGIN' }],
    description: expect.stringMatching(/趋势时段：/),
  });
});

test('denied alarm and command permissions leave the readings working', async ({ page, gateway }) => {
  gateway.alarmsDenied = true;
  gateway.commandsDenied = true;

  await page.goto(`/operations/trends?site=${SITE_ID}&window=1h`);

  await expect(page.getByRole('region', { name: '这段时间的读数' }).getByText('中央空调总功率').first()).toBeVisible();
  await expect(page.getByText('当前账号不能查看告警和控制指令')).toBeVisible();
  await expect(page.getByRole('region', { name: '事件时间轴' })).toHaveCount(0);
});
