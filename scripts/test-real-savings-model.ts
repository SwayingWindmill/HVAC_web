import assert from 'node:assert/strict';
import test from 'node:test';
import { boundaryLabel, costBasis, dayRows, fitChecks, hasDemandSavings, instantFromSiteInput, cumulativeCost, expectationRatio, measureActions, monthToDate, payback, savedBetween, savingsRate, siteInputValue, siteSavingsRate, sortMeasures, sumDemandMonths } from '../apps/hvac-web/src/features/savings/savings-model.ts';
import { candidateStatus, candidateStatusLabel, candidateSteps, executedAt, measureStage, measureSteps, measuresIn, type CandidateCommand, type CandidateState } from '../apps/hvac-web/src/features/conservation/conservation-model.ts';

type Measure = Parameters<typeof measureActions>[0];
type DayList = Parameters<typeof dayRows>[0];
type Baseline = Parameters<typeof fitChecks>[0];

const zone = 'Asia/Shanghai';
const totals = (days: number) => ({
  days,
  unpricedHours: 0,
  adjustedBaselineKWh: 0,
  actualKWh: 0,
  avoidedKWh: 0,
  avoidedCost: 0,
  plantKWh: 0,
});

test('a baseline passes Guideline 14 only when coverage, CV(RMSE) and NMBE all hold', () => {
  const model = { interceptKWh: 20, slope: 0.25, cvRmse: 0.12, nmbe: -0.004 };
  const baseline = { samples: 320, expectedHours: 336, model } as Baseline;
  assert.deepEqual(fitChecks(baseline).map((check) => check.pass), [true, true, true]);
  assert.equal(fitChecks(baseline)[0].value, '320 / 336（95%）');
  assert.deepEqual(fitChecks({ ...baseline, model: { ...model, cvRmse: 0.31, nmbe: 0.11 } } as Baseline).map((check) => check.pass), [true, false, false]);
  assert.equal(fitChecks({ ...baseline, model: { ...model, nmbe: -0.1 } } as Baseline)[2].pass, true);
});

test('a period too thin to fit is judged on its hours alone', () => {
  const checks = fitChecks({ samples: 15, expectedHours: 336, model: null } as Baseline);
  assert.deepEqual(checks.map((check) => check.pass), [false, null, null]);
  assert.deepEqual(checks.map((check) => check.value), ['15 / 336（4%）', '未计算', '未计算']);
});

test('only a failed baseline is refitted, and only until the first day is published', () => {
  assert.deepEqual(measureActions({ status: 'PLANNED', totals: totals(0) } as Measure), ['implement']);
  assert.deepEqual(measureActions({ status: 'IMPLEMENTED', totals: totals(0), baseline: { trusted: false } } as Measure), ['refit', 'end']);
  assert.deepEqual(measureActions({ status: 'IMPLEMENTED', totals: totals(0), baseline: { trusted: true } } as Measure), ['end']);
  assert.deepEqual(measureActions({ status: 'IMPLEMENTED', totals: totals(3), baseline: { trusted: true } } as Measure), ['end']);
  assert.deepEqual(measureActions({ status: 'ENDED', totals: totals(3) } as Measure), []);
});

test('verified days chart oldest first with each day\'s coverage', () => {
  const day = (date: string, avoided: number, hours = 24): DayList[number] => ({
    day: date,
    expectedHours: 24,
    hours,
    unpricedHours: 0,
    adjustedBaselineKWh: 1000,
    actualKWh: 1000 - avoided,
    avoidedKWh: avoided,
    avoidedCost: avoided * 0.8,
  } as DayList[number]);
  const rows = dayRows([day('2026-10-17', 90), day('2026-10-16', 100, 18)]);
  assert.deepEqual(rows.map((row) => [row.label, row.avoided, row.coverage]), [['10/16', 100, 0.75], ['10/17', 90, 1]]);
});

test('the savings rate is avoided energy over the adjusted baseline, absent before any day', () => {
  assert.equal(savingsRate({ ...totals(2), adjustedBaselineKWh: 2000, avoidedKWh: 190 }), 0.095);
  assert.equal(savingsRate(totals(0)), null);
});

// Measures on several machines add up against the whole plant: what it used plus what it avoided.
test("a Site's savings rate is avoided energy over what the plant would have used, absent before any day", () => {
  assert.equal(siteSavingsRate({ avoidedKWh: 100, plantKWh: 900 }), 0.1);
  assert.equal(siteSavingsRate({ avoidedKWh: 0, plantKWh: 0 }), null);
});

test("a measurement boundary is the plant meter or a machine's sub-meter, named as the plant page names it", () => {
  assert.equal(boundaryLabel(null, null), '冷站总电表');
  assert.equal(boundaryLabel('chwp', new Map([['chwp', 'CHWP-01']])), 'CHWP-01 电表');
  assert.equal(boundaryLabel('chwp', null), '设备电表');
});

test('the summary runs from the first of the Site month to the Site day', () => {
  assert.deepEqual(monthToDate(new Date('2026-10-31T17:30:00Z'), zone), { from: '2026-11-01', to: '2026-11-01' });
  assert.deepEqual(monthToDate(new Date('2026-10-12T04:00:00Z'), zone), { from: '2026-10-01', to: '2026-10-12' });
});

test('implementation times are entered on the Site clock whatever the browser zone', () => {
  assert.equal(instantFromSiteInput('2026-10-15T09:00', zone).toISOString(), '2026-10-15T01:00:00.000Z');
  assert.equal(siteInputValue(new Date('2026-10-15T01:00:00Z'), zone), '2026-10-15T09:00');
  assert.equal(instantFromSiteInput('2026-03-08T09:30', 'America/New_York').toISOString(), '2026-03-08T13:30:00.000Z');
});

test('avoided cost says when hours went unpriced for want of a tariff', () => {
  assert.equal(costBasis({ unpricedHours: 0 }), '按逐时分时电度电价，不含需量电费');
  assert.equal(costBasis({ unpricedHours: 24 }), '24 小时无电价，未计入；不含需量电费');
});

const listed = (id: string, status: 'PLANNED' | 'IMPLEMENTED' | 'ENDED', trusted: boolean | null, plannedAt = '2026-10-01T00:00:00Z') => ({
  id, name: `措施 ${id}`, status, plannedAt,
  baseline: trusted === null ? null : ({ trusted } as never),
});

test('measures waiting on a baseline lead the list, then counting, planned and ended, newest first', () => {
  const order = sortMeasures([
    listed('ended', 'ENDED', true),
    listed('planned', 'PLANNED', null),
    listed('counting-old', 'IMPLEMENTED', true, '2026-09-01T00:00:00Z'),
    listed('counting-new', 'IMPLEMENTED', true, '2026-10-02T00:00:00Z'),
    listed('blocked', 'IMPLEMENTED', false),
  ]).map((measure) => measure.id);
  assert.deepEqual(order, ['blocked', 'counting-new', 'counting-old', 'planned', 'ended']);
});

test("a measure's month is the days published inside it, and its trend adds the money up oldest first", () => {
  const days = [{ day: '2026-10-02', avoidedKWh: 20, avoidedCost: 15 }, { day: '2026-09-30', avoidedKWh: 10, avoidedCost: 8 }, { day: '2026-10-01', avoidedKWh: 12, avoidedCost: 9 }];
  assert.deepEqual(savedBetween(days, '2026-10-01', '2026-10-31'), { kwh: 32, cost: 24, days: 2 });
  assert.deepEqual(cumulativeCost(days), [8, 17, 32]);
});

test('expectation is judged over the counted days only, and needs an expected figure', () => {
  const counted = (avoidedKWh: number, days: number) => ({ ...totals(days), avoidedKWh });
  assert.equal(expectationRatio({ expectedAnnualKWh: 36_500, totals: counted(1_200, 10) }), 1.2);
  assert.equal(expectationRatio({ expectedAnnualKWh: null, totals: counted(1_200, 10) }), null);
  assert.equal(expectationRatio({ expectedAnnualKWh: 36_500, totals: counted(0, 0) }), null);
});

test('payback runs on money saved so far and says how many months are left at that pace', () => {
  const saved = (avoidedCost: number, days: number) => ({ ...totals(days), avoidedCost });
  assert.deepEqual(payback({ investmentCny: 38_000, totals: saved(24_000, 60) }), { share: 24_000 / 38_000, saved: 24_000, investment: 38_000, monthsLeft: 2 });
  assert.equal(payback({ investmentCny: 10_000, totals: saved(12_000, 60) })?.monthsLeft, 0);
  assert.equal(payback({ investmentCny: 10_000, totals: saved(12_000, 60) })?.share, 1);
  assert.equal(payback({ investmentCny: 10_000, totals: saved(0, 0) })?.monthsLeft, null);
  assert.equal(payback({ investmentCny: null, totals: saved(100, 3) }), null);
});

// 节能 page: each tab reads its own owner and status; saved energy only ever comes from a verified day.
test('a measure sits in 已批准 while planned, 执行中 until a day is verified, 已核实 once one is', () => {
  assert.equal(measureStage({ status: 'PLANNED', totals: totals(0) }), 'approved');
  assert.equal(measureStage({ status: 'IMPLEMENTED', totals: totals(0) }), 'executing');
  assert.equal(measureStage({ status: 'IMPLEMENTED', totals: totals(3) }), 'verified');
  assert.equal(measureStage({ status: 'ENDED', totals: totals(6) }), 'verified');
  // Ended before any day was verified: never counted as verified.
  assert.equal(measureStage({ status: 'ENDED', totals: totals(0) }), 'executing');
  const list = [{ status: 'PLANNED', totals: totals(0) }, { status: 'IMPLEMENTED', totals: totals(2) }] as const;
  assert.equal(measuresIn(list, 'verified').length, 1);
});

test('a candidate becomes a measure only once its command succeeded, and joins a plant measure already being verified', () => {
  const command = (status: CandidateCommand['status']): CandidateCommand => ({
    commandId: 'c1', status, updatedAt: '2026-12-04T03:00:00Z',
    transitions: status === 'SUCCEEDED' ? [{ toStatus: 'DISPATCHING', occurredAt: '2026-12-04T01:59:00Z' }, { toStatus: 'SUCCEEDED', occurredAt: '2026-12-04T02:00:00Z' }] : [],
  });
  const measure = (over: Record<string, unknown>) => ({
    id: 'm1', name: '冷冻水供水温度 7 → 8 °C', evidenceCommandId: 'c0', boundaryDeviceId: null, status: 'IMPLEMENTED',
    implementedAt: '2026-12-01T00:00:00Z', endedAt: null, totals: totals(0), ...over,
  }) as never;
  assert.equal(candidateStatus(undefined, []).status, 'open');
  assert.equal(candidateStatus(command('QUEUED'), []).status, 'sending');
  assert.equal(candidateStatus(command('OUTCOME_UNKNOWN'), []).status, 'unknown');
  assert.equal(candidateStatus(command('FAILED'), []).status, 'failed');
  // Executed with no measure yet: the page makes one, implemented when the command took effect.
  assert.deepEqual(candidateStatus(command('SUCCEEDED'), []), { status: 'executed', measureId: null, measureName: null, merged: false, executedAt: '2026-12-04T02:00:00Z' });
  assert.equal(executedAt(command('SUCCEEDED')), '2026-12-04T02:00:00Z');
  // The measure citing the command decides its stage.
  assert.equal(candidateStatus(command('SUCCEEDED'), [measure({ evidenceCommandId: 'c1', status: 'PLANNED', implementedAt: null })]).status, 'approved');
  assert.deepEqual(candidateStatus(command('SUCCEEDED'), [measure({ evidenceCommandId: 'c1' })]), { status: 'verifying', measureId: 'm1', measureName: '冷冻水供水温度 7 → 8 °C', merged: false, executedAt: '2026-12-04T02:00:00Z' });
  assert.equal(candidateStatus(command('SUCCEEDED'), [measure({ evidenceCommandId: 'c1', totals: totals(2) })]).status, 'verified');
  // A plant-meter measure already reporting holds the change; a second one would count the same energy twice.
  const joined = candidateStatus(command('SUCCEEDED'), [measure({})]);
  assert.equal(joined.status, 'verifying');
  assert.equal(joined.merged, true);
  // Not one on a machine's sub-meter, one implemented later, or one that ended before.
  assert.equal(candidateStatus(command('SUCCEEDED'), [measure({ boundaryDeviceId: 'd1' })]).status, 'executed');
  assert.equal(candidateStatus(command('SUCCEEDED'), [measure({ implementedAt: '2026-12-05T00:00:00Z' })]).status, 'executed');
  assert.equal(candidateStatus(command('SUCCEEDED'), [measure({ status: 'ENDED', endedAt: '2026-12-03T00:00:00Z' })]).status, 'executed');
});

test('candidate status and steps read in plain words, and nothing waits on a person registering it', () => {
  assert.equal(candidateStatusLabel('executed'), '已执行 · 后台正在自动开始核实');
  assert.equal(candidateStatusLabel('verifying'), '核实中');
  const state = (over: Partial<CandidateState>): CandidateState => ({ status: 'open', measureId: null, measureName: null, merged: false, executedAt: null, ...over });
  const open = candidateSteps({ proposedAt: '2026-12-04T00:00:00Z', source: '优化计算', state: state({}) });
  assert.deepEqual(open.map((step) => step.state), ['done', 'current', 'todo', 'todo']);
  assert.equal(open[1].note, '确认下发，指令执行成功后自动生成措施');
  const executed = candidateSteps({ proposedAt: '2026-12-04T00:00:00Z', source: '优化计算', state: state({ status: 'executed', executedAt: '2026-12-04T02:00:00Z' }) });
  assert.equal(executed[1].note, '后台正在自动生成措施并开始核实');
  const failed = candidateSteps({ proposedAt: '2026-12-04T00:00:00Z', source: '优化计算', state: state({ status: 'failed' }) });
  assert.equal(failed[1].warning, true);
  const merged = candidateSteps({
    proposedAt: '2026-12-04T00:00:00Z', source: '优化计算',
    state: state({ status: 'verifying', measureId: 'm1', measureName: '冷冻水供水温度 7 → 8 °C', merged: true, executedAt: '2026-12-04T02:00:00Z' }),
  });
  assert.deepEqual(merged.map((step) => step.state), ['done', 'done', 'done', 'current']);
  assert.equal(merged[1].note, '并入正在核实的「冷冻水供水温度 7 → 8 °C」');
  assert.equal(merged[2].at, '2026-12-04T02:00:00Z');
  assert.ok(![...open, ...executed, ...failed, ...merged].some((step) => step.note.includes('登记') || step.note.includes('打开本页')));
});

test("a measure's steps follow its own record: planned, implemented on a failed baseline, verified and ended", () => {
  const base = {
    status: 'PLANNED', evidence: '', evidenceCommandId: null, createdAt: '2026-10-01T00:00:00Z', plannedAt: '2026-10-02T00:00:00Z',
    implementedAt: null, endedAt: null, baseline: null, totals: totals(0),
  } as const;
  assert.deepEqual(measureSteps(base).map((step) => step.state), ['done', 'done', 'current', 'todo']);
  assert.equal(measureSteps(base)[0].note, '人工提出');
  const untrusted = measureSteps({ ...base, status: 'IMPLEMENTED', implementedAt: '2026-10-02T00:00:00Z', baseline: { from: '', to: '', samples: 15, expectedHours: 336, model: null, trusted: false, reason: 'TOO_FEW_HOURS' } });
  assert.equal(untrusted[3].note, '对比基线不可靠：对比基线期完整小时不足 72 小时');
  assert.equal(untrusted[3].warning, true);
  const ended = measureSteps({ ...base, status: 'ENDED', evidenceCommandId: 'c1', implementedAt: '2026-10-02T00:00:00Z', endedAt: '2026-10-09T00:00:00Z', totals: totals(6) });
  assert.deepEqual(ended.map((step) => step.state), ['done', 'done', 'done', 'done']);
  assert.equal(ended[0].note, '来自已执行的控制指令');
  assert.equal(ended[3].note, '已核实 6 天 · 已结束');
});

test('monthly demand-charge savings aggregate separately without altering energy-only Totals', () => {
  assert.equal(hasDemandSavings(undefined), false);
  assert.equal(hasDemandSavings({ demandSavings: { monthCount: 0, avoidedDemandKw: 0, avoidedDemandCostCny: 0, verifiedShavingCommands: 0 } }), false);
  assert.equal(hasDemandSavings({ demandSavings: { monthCount: 1, avoidedDemandKw: 15, avoidedDemandCostCny: 570, verifiedShavingCommands: 2 } }), true);
  assert.equal(sumDemandMonths([]), null);
  assert.deepEqual(sumDemandMonths([
    {
      billingMonth: '2026-09', billingMode: 'MONTHLY_MAX_KW', counterfactualPeakKw: 520, targetCeilingKw: 500,
      actualBilledPeakKw: 505, avoidedDemandKw: 15.25, demandRatePerKw: 40, avoidedDemandCostCny: 610,
      verifiedShavingCommands: 1, verifiedAt: '2026-10-01T00:00:00Z',
    },
    {
      billingMonth: '2026-10', billingMode: 'TOU_PERIOD_MAX_KW', counterfactualPeakKw: 540, targetCeilingKw: 500,
      actualBilledPeakKw: 529.5, avoidedDemandKw: 10.5, demandRatePerKw: 38, avoidedDemandCostCny: 399,
      verifiedShavingCommands: 2, verifiedAt: '2026-10-20T00:00:00Z',
    },
  ]), { monthCount: 2, avoidedDemandKw: 25.75, avoidedDemandCostCny: 1009, verifiedShavingCommands: 3 });
});
