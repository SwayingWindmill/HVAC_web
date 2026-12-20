import { SITE_ID } from './gateway';
import { expect, test } from './test';

const BTU_METER_DEVICE = '018f3e00-4000-7000-8000-000000000006';
const BTU_METER_ASSET = '01910000-0000-7000-8000-00000000000a';

test('a finding states its measurement against the threshold and opens its causes and actions', async ({ page }) => {
  await page.goto(`/operations/diagnostics?site=${SITE_ID}&range=all`);
  const findings = page.getByRole('list', { name: '诊断结论列表' });
  const item = findings.getByRole('button', { name: /冷冻水低温差/ });
  await expect(item).toHaveCount(1);
  await expect(item).toContainText('BTU-METER-01');
  await expect(item).toContainText('3.4 K');
  await expect(item).toContainText('轻微偏离');

  await item.click();
  await expect(page).toHaveURL(/inspect=/);
  await expect(item).toHaveAttribute('aria-current', 'true');
  const detail = page.getByRole('region', { name: '诊断结论详情' });
  await expect(detail).toContainText('测量值3.38 K');
  await expect(detail).toContainText('阈值3.5 K');
  await expect(detail).toContainText('降低冷冻水泵频率');
  await expect(detail.getByRole('link', { name: '前往调整水泵' })).toBeVisible();
});

test('running the diagnosis names the loop, and FDD reports a condition already found today as ongoing under its rule', async ({ page, gateway }) => {
  await page.goto(`/operations/diagnostics?site=${SITE_ID}`);
  const meter = page.getByRole('region', { name: '总电表与设备电表差额' });
  await expect(meter).toContainText('暂无记录');
  await expect(meter).not.toContainText('正常');
  await expect(meter).toContainText('近 7 天暂无超额记录');
  const rule = page.getByRole('region', { name: '冷冻水低温差' });
  await expect(rule).toContainText('第 1 版');
  await expect(rule.getByRole('button', { name: /最近 15 分钟温差低于 3.5 K（设计 5 K）时记为问题/ })).toBeVisible();
  await rule.getByRole('button', { name: '立即诊断' }).click();

  await expect(rule).toContainText('仍在持续');
  await expect(rule).toContainText('最近 15 分钟里冷站运行 15 分钟');
  await expect(rule).toContainText('问题仍在持续，24 小时内不重复记录');
  const [run] = gateway.writes.filter((write) => write.path === `/api/v1/sites/${SITE_ID}/fdd/evaluate/low-delta-t`);
  // The page names the loop only; the threshold and window are FDD's rule.
  expect(run.body).toEqual({ deviceId: BTU_METER_DEVICE, assetId: BTU_METER_ASSET });
});

test('each rule has a card: delta-T reads its last day, and the daily meter check marks the days it found a gap', async ({ page, gateway }) => {
  const recorded = gateway.findings[0]!;
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  gateway.findings.unshift({
    ...recorded, id: 'finding-meter', findingType: 'METER_IMBALANCE', evaluationFrom: yesterday, evaluationTo: yesterday, createdAt: yesterday,
    observedValue: 7.8, thresholdValue: 5, valueUnit: '%',
  });
  await page.goto(`/operations/diagnostics?site=${SITE_ID}`);
  await expect(page.getByRole('region', { name: '冷冻水低温差' })).toContainText(/近 24 小时.*1 条结论/);

  const meter = page.getByRole('region', { name: '总电表与设备电表差额' });
  await expect(meter).toContainText('偏大');
  await expect(meter).toContainText('7.8');
  await expect(meter).toContainText('近 7 天 · 1 天超出 · 1 条结论');
  await expect(meter.getByRole('listitem', { name: /超出 1 次/ })).toHaveCount(1);

  // The newest finding is open beside the list; the arrow keys walk to the next one.
  const list = page.getByRole('list', { name: '诊断结论列表' });
  const detail = page.getByRole('region', { name: '诊断结论详情' });
  await expect(detail.getByRole('heading', { level: 2 })).toHaveText(/总电表与设备电表差额偏大/);
  await list.getByRole('button').first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(detail.getByRole('heading', { level: 2 })).toHaveText(/冷冻水低温差/);
  await expect(list.getByRole('button', { name: /冷冻水低温差/ })).toBeFocused();
});

test('a plant that ran too little of the window is not judged, and nothing is recorded', async ({ page, gateway }) => {
  gateway.fddOperatingMinutes = 9;
  await page.goto(`/operations/diagnostics?site=${SITE_ID}`);
  const rule = page.getByRole('region', { name: '冷冻水低温差' });
  await expect(rule.getByRole('button', { name: /只看冷站运行（冷机开机、负荷率不低于 15%、冷冻水泵运行）的时间，运行不足窗口的 70% 时不判断/ })).toBeVisible();
  const findings = gateway.findings.length;
  await rule.getByRole('button', { name: '立即诊断' }).click();

  await expect(rule).toContainText('未运行');
  await expect(rule).toContainText('最近 15 分钟里冷站运行 9 分钟，不足 70%，不判断温差。');
  expect(gateway.findings).toHaveLength(findings);
});

test('a revised rule is what the page shows, and an unreadable rule says so', async ({ page, gateway }) => {
  gateway.fddRule = { ...gateway.fddRule!, revisionId: '01910000-0000-7000-8000-860000000002', revision: 2, minimumDeltaTC: 4, windowMinutes: 30 };
  await page.goto(`/operations/diagnostics?site=${SITE_ID}`);
  const rule = page.getByRole('region', { name: '冷冻水低温差' });
  await expect(rule).toContainText('第 2 版');
  await expect(rule).toContainText('30 分钟窗口');
  await expect(rule.getByRole('button', { name: /最近 30 分钟温差低于 4 K/ })).toBeVisible();

  gateway.fddRule = null;
  await page.reload();
  await expect(rule).toContainText('诊断规则暂不可用');
});

test('查看当时趋势 opens 历史趋势 from a diagnostic finding with loop delta-T readings first', async ({ page }) => {
  await page.goto(`/operations/diagnostics?site=${SITE_ID}&range=all`);
  await page.getByRole('list', { name: '诊断结论列表' }).getByRole('button', { name: /冷冻水低温差/ }).click();

  const detail = page.getByRole('region', { name: '诊断结论详情' });
  await detail.getByRole('link', { name: '查看当时趋势' }).click();

  await expect(page).toHaveURL(/\/operations\/trends/);
  await expect(page).toHaveURL(/source=diagnostic/);
  await expect(page).toHaveURL(/temperature_difference/);
  await expect(page.getByText('来自诊断：冷冻水低温差')).toBeVisible();
  await expect(page.getByRole('region', { name: '诊断相关读数' })).toBeVisible();
  await expect(page.getByRole('link', { name: /返回诊断/ })).toBeVisible();
});
