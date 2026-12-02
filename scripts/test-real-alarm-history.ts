import assert from 'node:assert/strict';
import test from 'node:test';
import { alarmDailyCounts, alarmPageStatus, alarmsByDevice, alarmsInWindow, meanTimeToClear, oldestUnacknowledged } from '../apps/hvac-web/src/features/alarms/alarm-history.ts';
import { buildAlarmTimeline, mergeAlarms, timelineTicks } from '../apps/hvac-web/src/features/alarms/alarm-timeline.ts';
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
  assert.deepEqual(alarmPageStatus([active[2]!], { pending: false, failed: false }), { tone: 'normal', text: '1 条活动告警均已确认，正在跟进', unacknowledged: 0 });
  assert.deepEqual(alarmPageStatus([], { pending: false, failed: false })?.text, '当前没有活动告警');
  assert.equal(oldestUnacknowledged(active)?.firstOccurredAt, '2026-10-10T04:00:00Z');
  assert.equal(oldestUnacknowledged([active[2]!]), null);
});

test('the timeline keeps alarms that overlap the window, clipped to it, lanes with waiting alarms first', () => {
  const at = (iso: string) => iso;
  const alarms = [
    alarm(at('2026-10-10T04:00:00Z'), 'MINOR', { alarmId: 'pump-old', deviceId: 'pump', condition: 'CLEARED', clearedAt: '2026-10-10T04:30:00Z', currentSeverity: 'MINOR' }),
    alarm(at('2026-10-10T05:30:00Z'), 'CRITICAL', { alarmId: 'chiller-now', deviceId: 'chiller', condition: 'ACTIVE', currentSeverity: 'CRITICAL' }),
    alarm(at('2026-10-09T20:00:00Z'), 'MAJOR', { alarmId: 'site-long', deviceId: undefined, condition: 'ACTIVE', currentSeverity: 'MAJOR' }),
    alarm(at('2026-10-01T00:00:00Z'), 'MAJOR', { alarmId: 'gone', deviceId: 'tower', condition: 'CLEARED', clearedAt: '2026-10-01T01:00:00Z', currentSeverity: 'MAJOR' }),
  ];
  const timeline = buildAlarmTimeline(alarms, '6h', now);
  assert.deepEqual(timeline.lanes.map((lane) => lane.deviceId), ['chiller', null, 'pump']);
  const site = timeline.lanes[1]!.segments[0]!;
  assert.equal(site.start, 0);
  assert.equal(site.clippedStart, true);
  assert.equal(site.end, 1);
  assert.equal(site.open, true);
  const pump = timeline.lanes[2]!.segments[0]!;
  assert.deepEqual([pump.start, pump.end, pump.open], [4 / 6, 4.5 / 6, false]);
  assert.deepEqual(timeline.bursts, []);
  assert.equal(buildAlarmTimeline(alarms, '6h', now, 1).hiddenLanes, 2);
});

test('timeline ticks fall on Site-local hours and midnights', () => {
  const from = now - 6 * 3_600_000; // 08:00 local
  assert.deepEqual(timelineTicks('6h', from, now, 'Asia/Shanghai').map((tick) => tick.label), ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00']);
  const day = timelineTicks('24h', now - 24 * 3_600_000, now, 'Asia/Shanghai').map((tick) => tick.label);
  assert.deepEqual(day, ['15:00', '18:00', '21:00', '00:00', '03:00', '06:00', '09:00', '12:00']);
  assert.deepEqual(timelineTicks('7d', now - 7 * 86_400_000, now, 'Asia/Shanghai').map((tick) => tick.label), ['10/4', '10/5', '10/6', '10/7', '10/8', '10/9', '10/10']);
});

test('merged alarm reads keep one row per alarm, the later read winning', () => {
  const first = alarm('2026-10-10T05:00:00Z', 'MINOR', { alarmId: 'a', condition: 'ACTIVE' });
  const later = { ...first, condition: 'CLEARED' } as AlarmInput;
  assert.deepEqual(mergeAlarms([first], undefined, [later]).map((item) => item.condition), ['CLEARED']);
});

test('alarms on two devices starting within ten minutes of each other form one burst; one device alone does not', () => {
  const started = (iso: string, deviceId: string, alarmId: string) => alarm(iso, 'MAJOR', { alarmId, deviceId, condition: 'ACTIVE', currentSeverity: 'MAJOR' });
  const timeline = buildAlarmTimeline([
    started('2026-10-10T05:00:00Z', 'chiller', 'a'),
    started('2026-10-10T05:08:00Z', 'tower', 'b'),
    started('2026-10-10T05:15:00Z', 'pump', 'c'),
    started('2026-10-10T05:40:00Z', 'pump', 'd'),
    started('2026-10-10T05:45:00Z', 'pump', 'e'),
  ], '6h', now);
  assert.deepEqual(timeline.bursts.map((burst) => [burst.key, burst.count, burst.start, burst.end]), [['a', 3, 5 / 6, 5.25 / 6]]);
});

test('alarms that overlap on one device stack into rows instead of hiding each other', () => {
  const timeline = buildAlarmTimeline([
    alarm('2026-10-10T01:00:00Z', 'MAJOR', { alarmId: 'a', deviceId: 'chiller', condition: 'ACTIVE', currentSeverity: 'MAJOR' }),
    alarm('2026-10-10T02:00:00Z', 'CRITICAL', { alarmId: 'b', deviceId: 'chiller', condition: 'ACTIVE', currentSeverity: 'CRITICAL' }),
    alarm('2026-10-10T00:30:00Z', 'MINOR', { alarmId: 'c', deviceId: 'chiller', condition: 'CLEARED', clearedAt: '2026-10-10T00:45:00Z', currentSeverity: 'MINOR' }),
  ], '6h', now);
  const [lane] = timeline.lanes;
  assert.deepEqual(lane!.segments.map((segment) => [segment.alarm.alarmId, segment.row]), [['c', 0], ['a', 0], ['b', 1]]);
  assert.equal(lane!.rows, 2);
});
