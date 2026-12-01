import assert from 'node:assert/strict';
import test from 'node:test';
import { alarmDailyCounts, alarmPageStatus, alarmsByDevice, alarmsInWindow, meanTimeToClear, oldestUnacknowledged } from '../apps/hvac-web/src/features/alarms/alarm-history.ts';
import { formatRelative } from '../apps/hvac-web/src/lib/operator-format.ts';

type AlarmInput = Parameters<typeof alarmDailyCounts>[0][number];
type Severity = NonNullable<AlarmInput['peakSeverity']>;

const now = Date.parse('2026-10-10T06:00:00Z'); // 14:00 in Asia/Shanghai
const alarm = (
  firstOccurredAt: string,
  raisedAt: Severity,
  overrides: Partial<AlarmInput> = {},
): AlarmInput => ({
  alarmId: firstOccurredAt,
  firstOccurredAt,
  peakSeverity: 'CRITICAL',
  deviceId: 'chiller',
  timeline: [{ operation: 'PUBLISH', currentSeverity: raisedAt }],
  ...overrides,
} as AlarmInput);

test('alarms count on the Site-local day they were raised, at the severity they were raised', () => {
  const rows = alarmDailyCounts([
    alarm('2026-10-09T17:00:00Z', 'MAJOR'), // 10/10 01:00 local
    alarm('2026-10-09T15:00:00Z', 'MINOR'), // 10/9 23:00 local
    alarm('2026-10-09T15:30:00Z', 'MINOR'),
    alarm('2026-09-01T00:00:00Z', 'CRITICAL'), // outside the window
  ], 'Asia/Shanghai', 3, now);
  assert.deepEqual(rows.map((row) => [row.label, row.MAJOR, row.MINOR, row.CRITICAL]), [
    ['10/8', 0, 0, 0],
    ['10/9', 0, 2, 0],
    ['10/10', 1, 0, 0],
  ]);
});

test('devices rank by alarms raised; Site-level alarms belong to none', () => {
  assert.deepEqual(alarmsByDevice([
    alarm('a', 'MINOR', { deviceId: 'pump' }),
    alarm('b', 'MINOR', { deviceId: 'chiller' }),
    alarm('c', 'MINOR', { deviceId: 'chiller' }),
    alarm('d', 'MINOR', { deviceId: undefined }),
  ]), [{ deviceId: 'chiller', count: 2 }, { deviceId: 'pump', count: 1 }]);
});

test('relative times read the way operators scan them', () => {
  assert.equal(formatRelative('2026-10-10T05:59:40Z', now), '刚刚');
  assert.equal(formatRelative('2026-10-10T05:48:00Z', now), '12 分钟前');
  assert.equal(formatRelative('2026-10-10T03:00:00Z', now), '3 小时前');
  assert.equal(formatRelative('2026-10-08T05:00:00Z', now), '2 天前');
});

test('mean time to clear counts only alarms that have cleared', () => {
  assert.equal(meanTimeToClear([
    alarm('2026-10-10T01:00:00Z', 'MINOR', { condition: 'CLEARED', clearedAt: '2026-10-10T01:30:00Z' }),
    alarm('2026-10-10T02:00:00Z', 'MINOR', { condition: 'CLEARED', clearedAt: '2026-10-10T03:30:00Z' }),
    alarm('2026-10-10T04:00:00Z', 'MINOR', { condition: 'ACTIVE' }),
  ]), 60 * 60_000);
  assert.equal(meanTimeToClear([alarm('2026-10-10T04:00:00Z', 'MINOR', { condition: 'ACTIVE' })]), null);
});

test('the window is whole Site-local days, the same days the trend draws', () => {
  const kept = alarmsInWindow([
    alarm('2026-10-07T16:00:00Z', 'MINOR'), // 10/8 00:00 local: first day of a 3-day window
    alarm('2026-10-07T15:59:00Z', 'MINOR'), // 10/7 23:59 local: outside
  ], 'Asia/Shanghai', 3, now);
  assert.deepEqual(kept.map((item) => item.firstOccurredAt), ['2026-10-07T16:00:00Z']);
});

test('the page status counts unacknowledged alarms, toned by the worst, and stays silent while loading', () => {
  const active = [
    alarm('2026-10-10T05:00:00Z', 'MINOR', { currentSeverity: 'MINOR', condition: 'ACTIVE' }),
    alarm('2026-10-10T04:00:00Z', 'CRITICAL', { currentSeverity: 'CRITICAL', condition: 'ACTIVE' }),
    alarm('2026-10-10T03:00:00Z', 'MAJOR', { currentSeverity: 'MAJOR', condition: 'ACTIVE', acknowledgement: { comment: '' } } as Partial<AlarmInput>),
  ];
  assert.equal(alarmPageStatus(undefined, { pending: true, failed: false }), null);
  assert.deepEqual(alarmPageStatus(undefined, { pending: false, failed: true })?.tone, 'warning');
  assert.deepEqual(alarmPageStatus(active, { pending: false, failed: false }), { tone: 'critical', text: '2 条告警未确认，1 条紧急', unacknowledged: 2 });
  assert.deepEqual(alarmPageStatus([active[2]!], { pending: false, failed: false }), { tone: 'normal', text: '1 条活动告警都已确认，跟进中', unacknowledged: 0 });
  assert.deepEqual(alarmPageStatus([], { pending: false, failed: false })?.text, '当前没有活动告警');
  assert.equal(oldestUnacknowledged(active)?.firstOccurredAt, '2026-10-10T04:00:00Z');
  assert.equal(oldestUnacknowledged([active[2]!]), null);
});
