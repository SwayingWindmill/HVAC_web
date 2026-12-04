import { readFileSync } from 'node:fs';
import { SITE_ID } from './gateway';
import { expect, test } from './test';

const MEASURES = `/api/v1/sites/${SITE_ID}/savings/measures`;

test('a measure is registered on the Site clock and implemented, and a baseline too thin to fit says so instead of verifying', async ({ page, gateway }) => {
  await page.goto(`/energy-analysis/savings?site=${SITE_ID}`);
  await expect(page).toHaveURL(new RegExp('/energy-analysis/conservation\?.*tab=verified'));
  await expect(page.getByText('还没有核实过节电的措施', { exact: false })).toBeVisible();
  await expect(page.getByRole('region', { name: '本月节能成效' })).toHaveCount(0);

  await page.getByRole('button', { name: '登记措施' }).first().click();
  await page.getByLabel('名称').fill('冷冻水供水温度由 7 °C 提高到 8 °C');
  await page.getByLabel('计划实施时间').fill('2026-10-12T15:17');
  await page.getByLabel('预期年节电量（kWh，可选）').fill('21000');
  await page.getByLabel('依据说明（可选）').fill('10 月 12 日优化建议');
  await page.getByRole('button', { name: '登记', exact: true }).click();

  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('计划中');
  await expect(sheet).toContainText('确认实施后，系统用实施前 14 天的逐时用电与供冷量算出对比基线');
  const [registered] = gateway.writes.filter((write) => write.path === MEASURES);
  expect(registered.csrfToken).toBe('e2e-csrf-token');
  expect(registered.body).toMatchObject({
    name: '冷冻水供水温度由 7 °C 提高到 8 °C', kind: 'SETPOINT_RESET', plannedAt: '2026-10-12T07:17:00.000Z',
    expectedAnnualKWh: 21000, evidence: '10 月 12 日优化建议',
  });

  await sheet.getByRole('button', { name: '确认实施' }).click();
  await page.getByLabel('实施时间').fill('2026-10-12T15:17');
  await expect(page.getByRole('button', { name: '确认实施并计算基线' })).toBeDisabled();
  await page.getByRole('checkbox', { name: '我确认措施实际生效时间无误，提交后将固定此前 14 天的对比基线' }).check();
  await page.getByRole('button', { name: '确认实施并计算基线' }).click();

  await expect(sheet).toContainText('对比基线不可靠，暂不统计');
  const [implemented] = gateway.writes.filter((write) => write.path.endsWith('/implement'));
  expect(implemented.body).toEqual({ implementedAt: '2026-10-12T07:17:00.000Z' });
  await expect(sheet).toContainText('对比基线期完整小时不足 72 小时');
  const checks = sheet.getByRole('table', { name: '对比基线的检验' });
  await expect(checks.getByRole('row').filter({ hasText: '数据完整度' })).toContainText('15 / 336（4%）');
  await expect(checks.getByRole('row').filter({ hasText: '预测误差' })).toContainText('未计算');
  await expect(sheet).toContainText('数据不足，未计算');
  await expect(sheet.getByRole('button', { name: '重新计算基线' })).toBeVisible();

  await page.keyboard.press('Escape');
  // Implemented but not yet verified: it waits in 执行中, and no saving is counted for it.
  await page.getByRole('tab', { name: /执行中/ }).click();
  const row = page.getByRole('table', { name: '执行中的措施' }).getByRole('row').filter({ hasText: '冷冻水供水温度' });
  await expect(row).toContainText('对比基线期完整小时不足 72 小时');
  await expect(row).toContainText('对比基线不可靠');
  const steps = page.getByRole('region', { name: '选中措施' }).getByRole('list', { name: '进度' });
  await expect(steps.getByRole('listitem').nth(3)).toContainText('对比基线不可靠：对比基线期完整小时不足 72 小时');
  await expect(page.getByRole('region', { name: '本月节能成效' })).toHaveCount(0);
});

test('a measure on the plant meter reports alone, and the owner says so', async ({ page, gateway }) => {
  await page.goto(`/energy-analysis/savings?site=${SITE_ID}`);
  for (const name of ['提高冷冻水供水温度', '冷却塔风机变频']) {
    await page.getByRole('button', { name: '登记措施' }).first().click();
    await page.getByLabel('名称').fill(name);
    await page.getByRole('button', { name: '登记', exact: true }).click();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: '确认实施' }).click();
    await page.getByRole('checkbox', { name: '我确认措施实际生效时间无误，提交后将固定此前 14 天的对比基线' }).check();
    await page.getByRole('button', { name: '确认实施并计算基线' }).click();
    if (name === '冷却塔风机变频') {
      await expect(page.getByRole('dialog', { name: '确认这项措施已经实施？' })).toContainText('也不能和单台设备的措施同时统计');
    } else {
      await expect(sheet).toContainText('对比基线不可靠');
      await page.keyboard.press('Escape');
    }
  }
  expect(gateway.measures.filter((measure) => measure.status === 'IMPLEMENTED')).toHaveLength(1);
});

// The planned time defaults to when the form is opened, and the clock passing a minute must not wipe what was typed.
test('a new measure is planned for when the form is opened and keeps what was typed while the clock runs', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-20T10:00:30+08:00') });
  await page.goto(`/energy-analysis/savings?site=${SITE_ID}`);
  const open = page.getByRole('button', { name: '登记措施' }).first();
  await expect(open).toBeVisible();
  await page.clock.fastForward('02:00:00');
  await open.click();
  await expect(page.getByLabel('计划实施时间')).toHaveValue('2026-10-20T12:00');
  await page.getByLabel('名称').fill('冷冻泵降频');
  await page.clock.fastForward('01:00');
  await page.getByLabel('计量电表').click();
  await page.getByRole('option', { name: 'CT-01 电表' }).click();
  await expect(page.getByLabel('名称')).toHaveValue('冷冻泵降频');
  await expect(page.getByLabel('计量电表')).toHaveText('CT-01 电表');
});

// Each machine's sub-meter is its own boundary: measures on two machines report at once.
test("measures on two machines' sub-meters report side by side", async ({ page, gateway }) => {
  await page.goto(`/energy-analysis/savings?site=${SITE_ID}`);
  for (const [name, machine] of [['冷冻泵降频', 'CHWP-01'], ['冷却塔风机变频', 'CT-01']]) {
    await page.getByRole('button', { name: '登记措施' }).first().click();
    await page.getByLabel('名称').fill(name);
    await page.getByLabel('计量电表').click();
    await page.getByRole('option', { name: `${machine} 电表` }).click();
    await page.getByRole('button', { name: '登记', exact: true }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toContainText(`计量电表${machine} 电表`);
    await sheet.getByRole('button', { name: '确认实施' }).click();
    await page.getByRole('checkbox', { name: '我确认措施实际生效时间无误，提交后将固定此前 14 天的对比基线' }).check();
    await page.getByRole('button', { name: '确认实施并计算基线' }).click();
    await expect(sheet).toContainText('对比基线不可靠');
    await page.keyboard.press('Escape');
  }
  const registered = gateway.writes.filter((write) => write.path === MEASURES).map((write) => write.body?.boundaryDeviceId);
  expect(registered.every((id) => typeof id === 'string')).toBe(true);
  expect(new Set(registered).size).toBe(2);
  expect(gateway.measures.filter((measure) => measure.status === 'IMPLEMENTED')).toHaveLength(2);
  await page.getByRole('tab', { name: /执行中/ }).click();
  const rows = page.getByRole('table', { name: '执行中的措施' }).getByRole('row');
  await expect(rows.filter({ hasText: '冷冻泵降频' })).toContainText('CHWP-01 电表');
  await expect(rows.filter({ hasText: '冷却塔风机变频' })).toContainText('CT-01 电表');
  await expect(rows.filter({ hasText: '对比基线不可靠' })).toHaveCount(2);
});

test('a measure cites the setpoint command it came from, named as the control page names it', async ({ page, gateway }) => {
  await page.goto(`/operations/control?site=${SITE_ID}`);
  const faceplate = page.getByRole('complementary', { name: '设备精密操控台' });
  await expect(faceplate.getByRole('heading', { level: 2 })).toHaveText('CHILLER-01');
  await faceplate.getByText('调整设定值…').click();
  const setpointInput = faceplate.getByRole('textbox', { name: '冷冻水出水设定温度目标值' });
  await setpointInput.fill('8');
  await setpointInput.press('Enter');
  await page.getByRole('alertdialog').getByRole('button', { name: '确认下发' }).click();
  await page.getByRole('button', { name: /^指令记录/ }).click();
  await expect(page.getByRole('list', { name: '指令记录' }).getByRole('listitem').first()).toContainText('已执行');

  await page.goto(`/energy-analysis/savings?site=${SITE_ID}`);
  await page.getByRole('button', { name: '登记措施' }).first().click();
  await page.getByLabel('名称').fill('冷冻水供水温度由 7 °C 提高到 8 °C');
  await page.getByLabel('依据指令（可选）').click();
  await page.getByRole('option', { name: /CHILLER-01 冷冻水出水设定温度 → 8\.0 °C/ }).click();
  await page.getByRole('button', { name: '登记', exact: true }).click();

  await expect.poll(() => gateway.writes.filter((write) => write.path === MEASURES).length).toBe(1);
  const [registered] = gateway.writes.filter((write) => write.path === MEASURES);
  expect(registered.body?.evidenceCommandId).toBe(gateway.commands[0].commandId);
  const evidence = page.getByRole('dialog').getByRole('link', { name: /CHILLER-01 冷冻水出水设定温度 → 8\.0 °C/ });
  await expect(evidence).toBeVisible();
  await evidence.click();
  await expect(page).toHaveURL(new RegExp(`/operations/control\\?.*inspect=${gateway.commands[0].commandId}`));
});

// Recorded on the local stack from replayed history: Site A's setpoint raised to 8 °C on 2026-09-29.
test('a verified measure shows its trusted baseline and what each day saved', async ({ page, gateway }) => {
  const verified = JSON.parse(readFileSync(new URL('./fixtures/savings-measure-verified.json', import.meta.url), 'utf8'));
  gateway.measures.push(verified);
  await page.goto(`/energy-analysis/savings?site=${SITE_ID}&inspect=${verified.id}`);

  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('已结束');
  await expect(sheet).toContainText('累计节电373 kWh');
  await expect(sheet).toContainText('节省电费¥353');
  await expect(sheet).toContainText('节电率1.5%');
  const checks = sheet.getByRole('table', { name: '对比基线的检验' });
  await expect(checks.getByRole('row').filter({ hasText: '数据完整度' })).toContainText('336 / 336（100%）');
  await expect(checks.getByLabel('未通过')).toHaveCount(0);
  await expect(sheet.getByLabel('每日节电量')).toBeVisible();
  const days = sheet.getByRole('table', { name: '每日节电' });
  await expect(days.getByRole('row')).toHaveCount(7);
  await expect(days.getByRole('row').filter({ hasText: '2026-10-02' })).toContainText('81');
  await expect(days.getByRole('row').filter({ hasText: '2026-09-30' })).toContainText('100%');
  await expect(sheet.getByRole('button', { name: '重新计算基线' })).toHaveCount(0);
});

// Recorded on the local stack from replayed history: Site B's chilled water pump cut from 50 Hz to
// 45 Hz on 2026-09-08 09:00, verified on its sub-meter; moved onto the e2e Site's own CHWP-01.
test("a measure verified on a machine's sub-meter fits that machine against plant cooling", async ({ page, gateway }) => {
  const verified = JSON.parse(readFileSync(new URL('./fixtures/savings-measure-device-verified.json', import.meta.url), 'utf8'));
  gateway.measures.push(verified);
  await page.goto(`/energy-analysis/savings?site=${SITE_ID}&inspect=${verified.id}`);

  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('计量电表CHWP-01 电表');
  await expect(sheet).toContainText('对比基线');
  await expect(sheet).toContainText('CHWP-01 电表');
  await expect(sheet).toContainText('设备用电 = 45.0 + 0.000 × 冷站供冷量');
  await expect(sheet).toContainText('累计节电1,646 kWh');
  await expect(sheet).toContainText('节电率27.1%');
  await expect(sheet.getByRole('table', { name: '每日节电' }).getByRole('row')).toHaveCount(7);
});

test('a bivariate cooling + wet-bulb measure shows R² fit check, bivariate equation, and condition anchors', async ({ page }) => {
  const base = JSON.parse(readFileSync(new URL('./fixtures/savings-measure-verified.json', import.meta.url), 'utf8'));
  const bivariateMeasure = {
    ...base,
    id: '01a13485-8ca3-7a8a-9467-c2506b049999',
    name: '冷却水与湿球联动优化',
    baseline: {
      ...base.baseline,
      model: {
        modelKind: 'BIVARIATE_COOLING_WET_BULB',
        interceptKWh: 82.4,
        slope: 0.168,
        wetBulbSlope: 2.45,
        rSquared: 0.942,
        meanWetBulbC: 24.5,
        cvRmse: 0.08,
        nmbe: -0.002,
      },
    },
    days: base.days.slice(0, 2).map((day: Record<string, unknown>, index: number) => ({
      ...day,
      meanWetBulbC: index === 0 ? 23.2 : 23.8,
      meanDryBulbC: index === 0 ? 27.5 : 28.4,
      meanLoadRatio: index === 0 ? 0.62 : 0.68,
      aiClosedLoopShare: index === 0 ? 0.8 : 0.85,
    })),
  };
  const { days: _days, ...bivariateSummary } = bivariateMeasure;

  await page.route(`**/api/v1/sites/${SITE_ID}/savings/**`, async (route) => {
    const request = route.request();
    if (request.method() !== 'GET') return route.fallback();
    const url = new URL(request.url());
    if (url.pathname === `/api/v1/sites/${SITE_ID}/savings/measures`) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [bivariateSummary] }) });
    }
    if (url.pathname === `/api/v1/sites/${SITE_ID}/savings/summary`) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ from: url.searchParams.get('from'), to: url.searchParams.get('to'), totals: bivariateMeasure.totals }),
      });
    }
    if (url.pathname === `/api/v1/sites/${SITE_ID}/savings/measures/${bivariateMeasure.id}`) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(bivariateMeasure) });
    }
    return route.fallback();
  });

  await page.goto(`/energy-analysis/savings?site=${SITE_ID}&inspect=${bivariateMeasure.id}`);

  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('冷负荷 + 室外湿球双变量');
  await expect(sheet).toContainText('用电 = 82.4 + 0.168 × 冷站供冷量 + 2.450 × 室外湿球温度');
  await expect(sheet).toContainText('基线平均湿球 24.5 °C');
  const checks = sheet.getByRole('table', { name: '对比基线的检验' });
  await expect(checks.getByRole('row').filter({ hasText: '相关程度' })).toContainText('0.942');

  const days = sheet.getByRole('table', { name: '每日节电' });
  await expect(days).toContainText('室外湿球');
  await expect(days).toContainText('负荷率');
  await expect(days).toContainText('AI 自动控制占比');
  await expect(days.getByRole('row').filter({ hasText: '2026-10-01' })).toContainText('23.8 °C');
  await expect(days.getByRole('row').filter({ hasText: '2026-10-01' })).toContainText('68%');
  await expect(days.getByRole('row').filter({ hasText: '2026-10-01' })).toContainText('85%');
});

// A measure counting this month shows in 已核实 what it saved this month; its column adds what was expected and its payback.
test("a verified measure shows the month's saving in its row, the expectation and payback beside it, and the month adds up its days", async ({ page, gateway }) => {
  await page.clock.install({ time: new Date('2026-10-05T10:00:00+08:00') });
  const verified = JSON.parse(readFileSync(new URL('./fixtures/savings-measure-verified.json', import.meta.url), 'utf8'));
  gateway.measures.push({ ...verified, status: 'IMPLEMENTED', endedAt: null, expectedAnnualKWh: 21000, investmentCny: 1000 });
  await page.goto(`/energy-analysis/savings?site=${SITE_ID}`);

  const row = page.getByRole('table', { name: '已核实的措施' }).getByRole('row').filter({ hasText: verified.name });
  await expect(row).toContainText('¥309');
  await expect(row).toContainText('373 kWh');
  const rail = page.getByRole('region', { name: '选中措施' });
  await expect(rail).toContainText('达成预期108.2%');
  await expect(rail).toContainText('投资回本35%');
  await expect(rail.getByRole('list', { name: '进度' }).getByRole('listitem').nth(3)).toContainText('已核实 6 天');
  await expect(page.getByRole('region', { name: '本月节能成效' })).toContainText('¥309');
  await rail.getByRole('button', { name: '对比基线与每天结果 ›' }).click();
  await expect(page.getByRole('dialog')).toContainText('累计节电373 kWh');
});
