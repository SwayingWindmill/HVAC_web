import assert from 'node:assert/strict';
import test from 'node:test';
import { alarmSummary, findingSummary, monthCalendar, recentMonths, summarySentence, reportWindow, snapshotDays, snapshotPeak, workOrderSummary, yearMonths, yearRows, yearTotals } from '../apps/hvac-web/src/features/reports/report-model.ts';

type AlarmsArg = Parameters<typeof alarmSummary>[0];
type OrdersArg = Parameters<typeof workOrderSummary>[0];
type FindingsArg = Parameters<typeof findingSummary>[0];
type SnapshotsArg = Parameters<typeof yearRows>[1];
type LiveMapArg = Parameters<typeof yearRows>[2];
type SnapshotReport = Parameters<typeof snapshotDays>[0];

const zone = 'Asia/Shanghai';

test('a past month runs midnight to midnight on the Site clock, compared with the whole month before', () => {
  const window = reportWindow('2026-09', new Date('2026-10-12T04:00:00Z'), zone);
  assert.equal(window.from.toISOString(), '2026-08-31T16:00:00.000Z');
  assert.equal(window.to.toISOString(), '2026-09-30T16:00:00.000Z');
  assert.equal(window.complete, true);
  assert.equal(window.previousFrom.toISOString(), '2026-07-31T16:00:00.000Z');
  assert.equal(window.previousTo.toISOString(), '2026-08-31T16:00:00.000Z');
  assert.equal(window.days, 30);
});

test('the current month runs to now, compared with the same span of the month before', () => {
  const now = new Date('2026-10-12T04:00:00Z');
  const window = reportWindow('2026-10', now, zone);
  assert.equal(window.from.toISOString(), '2026-09-30T16:00:00.000Z');
  assert.equal(window.to.toISOString(), now.toISOString());
  assert.equal(window.complete, false);
  assert.equal(window.previousFrom.toISOString(), '2026-08-31T16:00:00.000Z');
  assert.equal(window.previousTo.getTime(), window.previousFrom.getTime() + (now.getTime() - window.from.getTime()));
});

test('the month picker offers the current month and the eleven before it, newest first', () => {
  const months = recentMonths(new Date('2026-01-05T04:00:00Z'), zone);
  assert.equal(months.length, 12);
  assert.deepEqual(months.slice(0, 3), ['2026-01', '2025-12', '2025-11']);
});

const from = new Date('2026-08-31T16:00:00Z');
const to = new Date('2026-09-30T16:00:00Z');

test('alarms raised in the month are counted by severity, with how long cleared ones lasted', () => {
  const alarm = (firstOccurredAt: string, currentSeverity: string, clearedAt?: string): AlarmsArg[number] => ({
    firstOccurredAt,
    currentSeverity,
    peakSeverity: currentSeverity,
    clearedAt,
    condition: clearedAt ? 'CLEARED' : 'ACTIVE',
  } as AlarmsArg[number]);
  const summary = alarmSummary([
    alarm('2026-09-02T00:00:00Z', 'CRITICAL', '2026-09-02T01:00:00Z'),
    alarm('2026-09-10T00:00:00Z', 'MINOR', '2026-09-10T00:30:00Z'),
    alarm('2026-09-20T00:00:00Z', 'MINOR'),
    alarm('2026-08-20T00:00:00Z', 'MAJOR', '2026-09-03T00:00:00Z'),
  ], from, to);
  assert.equal(summary.raised, 3);
  assert.equal(summary.cleared, 2);
  assert.equal(summary.meanMinutesToClear, 45);
  assert.deepEqual(summary.bySeverity, { CRITICAL: 1, MAJOR: 0, MINOR: 2, WARNING: 0, INFO: 0 });
});

test('work orders opened in the month, and those completed in it whenever they were opened', () => {
  const order = (createdAt: string, completedAt?: string, status = completedAt ? 'COMPLETED' : 'OPEN'): OrdersArg[number] => ({
    createdAt,
    status,
    timeline: completedAt ? [{ operation: 'COMPLETE', occurredAt: completedAt }] : [],
  } as OrdersArg[number]);
  const summary = workOrderSummary([
    order('2026-09-05T00:00:00Z', '2026-09-06T00:00:00Z'),
    order('2026-09-15T00:00:00Z'),
    order('2026-08-25T00:00:00Z', '2026-09-02T00:00:00Z'),
    order('2026-08-10T00:00:00Z', '2026-08-12T00:00:00Z'),
  ], from, to);
  assert.deepEqual(summary, { opened: 2, completed: 2, stillOpen: 1 });
});

test('findings in the month are grouped by what they found, most frequent first', () => {
  const finding = (evaluationTo: string, findingType: string): FindingsArg[number] => ({
    evaluationTo,
    findingType,
  } as FindingsArg[number]);
  const summary = findingSummary([
    finding('2026-09-03T00:00:00Z', 'CHILLED_WATER_LOW_DELTA_T'),
    finding('2026-09-04T00:00:00Z', 'CHILLED_WATER_LOW_DELTA_T'),
    finding('2026-09-05T00:00:00Z', 'OTHER'),
    finding('2026-10-01T00:00:00Z', 'OTHER'),
  ], from, to);
  assert.equal(summary.count, 3);
  assert.deepEqual(summary.byType, [{ findingType: 'CHILLED_WATER_LOW_DELTA_T', count: 2 }, { findingType: 'OTHER', count: 1 }]);
});

const snapshot = (
  month: string,
  electricityKWh: number,
  coolingKWh: number,
  energyCostCNY: number | null,
  days: Array<{ date: string; electricityKWh: number; coolingKWh: number; cop: number; energyCostCNY: number }> = [],
): SnapshotsArg[number] => ({
  id: `snapshot-${month}`,
  month,
  version: 2,
  generatedAt: '2026-10-01T03:00:05Z',
  report: {
    schemaVersion: 1,
    month,
    timezone: zone,
    daysInMonth: 30,
    daysWithData: days.length,
    electricityKWh,
    coolingKWh,
    cop: coolingKWh / electricityKWh,
    energyCostCNY,
    energyCostStatus: energyCostCNY === null ? 'NO_TARIFF' : 'PRICED',
    tariffPeriods: [],
    days,
    findings: { count: 0, byType: [] },
    savings: { days: 0, adjustedBaselineKWh: 0, avoidedKWh: 0, avoidedCost: 0, unpricedHours: 0, plantKWh: 0 },
  },
} as SnapshotsArg[number]);

test('a year runs January to the current month, or all twelve once it is over', () => {
  assert.deepEqual(yearMonths(2026, new Date('2026-03-15T04:00:00Z'), zone), ['2026-01', '2026-02', '2026-03']);
  assert.equal(yearMonths(2025, new Date('2026-03-15T04:00:00Z'), zone).length, 12);
});

test("a year's months come from their snapshots, else from the live series, else have no data", () => {
  const rows = yearRows(
    ['2026-08', '2026-09', '2026-10'],
    [snapshot('2026-09', 100, 400, 80)],
    new Map([
      ['2026-08', { electricityKWh: 90, coolingKWh: 360, energyCost: null }],
      ['2026-09', { electricityKWh: 1, coolingKWh: 1, energyCost: 1 }],
    ]) as LiveMapArg,
  );
  assert.deepEqual(rows.map((row) => [row.month, row.source, row.electricityKWh]), [['2026-08', 'live', 90], ['2026-09', 'snapshot', 100], ['2026-10', 'none', null]]);
  assert.equal(rows[1].version, 2);
  assert.equal(rows[0].cop, 4);
  assert.equal(rows[2].daysInMonth, 31);
});

test("a year's cost is only shown when every month with energy has one", () => {
  const priced = yearTotals(yearRows(['2026-09'], [snapshot('2026-09', 100, 400, 80)], new Map() as LiveMapArg));
  assert.equal(priced.energyCost, 80);
  assert.equal(priced.cop, 4);
  const partial = yearTotals(yearRows(
    ['2026-08', '2026-09'],
    [{
      ...snapshot('2026-09', 100, 400, 80),
      report: { ...snapshot('2026-09', 100, 400, 80).report, crossGapElectricityKWh: 18 } as SnapshotReport,
    }],
    new Map([['2026-08', { electricityKWh: 90, crossGapElectricityKWh: 12, coolingKWh: 360, energyCost: null }]]) as LiveMapArg,
  ));
  assert.equal(partial.electricityKWh, 190);
  assert.equal(partial.crossGapElectricityKWh, 30);
  assert.equal(partial.energyCost, null);
});

test("a snapshot's days fill the month's axis, with gaps for days without metering", () => {
  const stored = snapshot('2026-09', 30, 120, 25, [
    { date: '2026-09-02', electricityKWh: 20, coolingKWh: 80, cop: 4, energyCostCNY: 16 },
    { date: '2026-09-05', electricityKWh: 10, coolingKWh: 40, cop: 4, energyCostCNY: 9 },
  ]);
  const days = snapshotDays(stored.report);
  assert.equal(days.length, 30);
  assert.deepEqual(days[1], { label: '9/2', electricityKWh: 20, cop: 4 });
  assert.deepEqual(days[0], { label: '9/1', electricityKWh: null, cop: null });
  assert.deepEqual(snapshotPeak(stored.report), { label: '9/2 周三', electricityKWh: 20 });
});

test('the summary sentence leads with cost, names the baseline, and tones each change by whether it helps', () => {
  const text = (parts: ReturnType<typeof summarySentence>) => parts.map((part) => part.text).join('');
  const parts = summarySentence({
    costCNY: { current: 60259, previous: 64880 },
    electricityKWh: { current: 72697, previous: 77310 },
    coolingKWh: { current: 209459, previous: 205100 },
    cop: { current: 2.88, previous: 2.65 },
    previousLabel: '8 月',
  });
  assert.equal(text(parts), '电费 ¥60,259，较 8 月减少 7.1%；供冷增加 2.1%，用电减少 6.0%；综合能效提升至 2.88。');
  assert.deepEqual(parts.filter((part) => part.tone).map((part) => part.tone), ['better', 'better', 'better']);

  // Without a Tariff or a month to compare, it says what there is and claims no change.
  assert.equal(text(summarySentence({
    costCNY: { current: null, previous: null },
    electricityKWh: { current: 919, previous: 919 },
    coolingKWh: { current: 3198, previous: null },
    cop: { current: 3.48, previous: null },
    previousLabel: null,
  })), '空调用电 919 kWh；综合能效 3.48。');
  assert.equal(text(summarySentence({
    costCNY: { current: null, previous: null },
    electricityKWh: { current: null, previous: 10 },
    coolingKWh: { current: null, previous: null },
    cop: { current: null, previous: null },
    previousLabel: '上月同期',
  })), '该时段无计量数据。');
});

test('a month calendar starts on Monday and keeps every day, metered or not', () => {
  const calendar = monthCalendar('2026-09', [{ electricityKWh: 100, cop: 3 }]);
  assert.equal(calendar.leading, 1); // 2026-09-01 is a Tuesday
  assert.equal(calendar.days.length, 30);
  assert.deepEqual(calendar.days[0], { day: 1, weekday: '周二', electricityKWh: 100, cop: 3 });
  assert.equal(calendar.days[29].electricityKWh, null);
  assert.equal(monthCalendar('2026-11', []).leading, 6); // a Sunday
});
