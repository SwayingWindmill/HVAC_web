import assert from 'node:assert/strict';
import test from 'node:test';
import type { Finding } from '../apps/hvac-web/src/features/diagnostics/diagnostics-model.ts';
import { dailyCheckState, durationLabel, groupByDay, lastDays, lowDeltaTState, minutesBelow, outcomeSentence } from '../apps/hvac-web/src/features/diagnostics/diagnostics-overview.ts';

const TZ = 'Asia/Shanghai';
// 2026-12-01 16:00 at the Site.
const NOW = Date.parse('2026-12-01T08:00:00Z');
const finding = (id: string, evaluationTo: string): Finding => ({
  id, assetId: 'a', findingType: 'METER_IMBALANCE', evaluationFrom: evaluationTo, evaluationTo,
  observedValue: 7.8, thresholdValue: 5, valueUnit: '%', confidence: 0.9, createdAt: evaluationTo,
});

test('findings group by the Site calendar day, labelled 今天 / 昨天 / MM/DD', () => {
  const groups = groupByDay([
    finding('a', '2026-12-01T01:00:00Z'),
    finding('b', '2026-11-30T17:30:00Z'), // 01:30 on 12/01 at the Site
    finding('c', '2026-11-30T15:00:00Z'), // 23:00 on 11/30 at the Site
    finding('d', '2026-11-27T02:00:00Z'),
  ], TZ, NOW);
  assert.deepEqual(groups.map((group) => [group.label, group.findings.map((item) => item.id)]), [
    ['今天', ['a', 'b']], ['昨天', ['c']], ['11/27', ['d']],
  ]);
});

test('the last seven days run oldest first and count each day, empty days included', () => {
  const days = lastDays([finding('a', '2026-12-01T01:00:00Z'), finding('b', '2026-11-29T01:00:00Z'), finding('c', '2026-11-29T03:00:00Z')], NOW, TZ);
  assert.deepEqual(days.map((day) => `${day.label}:${day.count}`), ['11/25:0', '11/26:0', '11/27:0', '11/28:0', '11/29:2', '11/30:0', '今天:1']);
});

test('the daily meter check is off only while its last run, today or yesterday, found a gap, and unknown without findings', () => {
  assert.equal(dailyCheckState(lastDays([finding('a', '2026-11-30T01:00:00Z')], NOW, TZ)), 'off');
  assert.equal(dailyCheckState(lastDays([finding('a', '2026-11-28T01:00:00Z')], NOW, TZ)), 'normal');
  assert.equal(dailyCheckState(lastDays([], NOW, TZ)), 'unknown');
});

test('delta-T is off below the threshold and unknown without a reading or a rule', () => {
  assert.equal(lowDeltaTState(3.2, 3.5), 'off');
  assert.equal(lowDeltaTState(3.5, 3.5), 'normal');
  assert.equal(lowDeltaTState(null, 3.5), 'unknown');
  assert.equal(lowDeltaTState(4, null), 'unknown');
});

test('time below the threshold counts quarter hours and reads in hours and minutes', () => {
  assert.equal(minutesBelow([{ average: 3 }, { average: 3.4 }, { average: 3.6 }, { average: 5 }, { average: 2 }], 3.5), 45);
  assert.equal(durationLabel(45), '45 分钟');
  assert.equal(durationLabel(120), '2 小时');
  assert.equal(durationLabel(135), '2 小时 15 分钟');
});

test('a manual run that found the plant idle says so and does not judge delta-T', () => {
  const rule = { windowMinutes: 15, minimumDeltaTC: 3.5, operatingGates: { minimumOperatingShare: 0.7 } };
  assert.equal(outcomeSentence({ status: 'NOT_OPERATING', observedValue: 0, rule, window: { operatingMinutes: 9 } }), '最近 15 分钟里冷站运行 9 分钟，不足 70%，不判断温差。');
  assert.equal(outcomeSentence({ status: 'ONGOING', observedValue: 3.38, rule, window: { operatingMinutes: 15 } }), '最近 15 分钟里冷站运行 15 分钟，温差 3.4 K，仍低于阈值 3.5 K，问题仍在持续，24 小时内不重复记录。');
});
