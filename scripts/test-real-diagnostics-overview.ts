import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBypassMixingDetail, ruleFor, STOPPED_BRANCH_BYPASS_RULE, type Finding } from '../apps/hvac-web/src/features/diagnostics/diagnostics-model.ts';
import {
  bypassMixingOutcomeSentence,
  bypassMixingState,
  dailyCheckState,
  durationLabel,
  groupByDay,
  lastDays,
  lowDeltaTState,
  minutesBelow,
  outcomeSentence,
  type BypassMixingOutcomeSummary,
} from '../apps/hvac-web/src/features/diagnostics/diagnostics-overview.ts';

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

test('stopped-branch bypass mixing rule registers and parses valid detail payloads strictly', () => {
  assert.equal(ruleFor('STOPPED_BRANCH_BYPASS_MIXING'), STOPPED_BRANCH_BYPASS_RULE);
  assert.equal(STOPPED_BRANCH_BYPASS_RULE.title, '停机冷机支路混水');
  const parsed = parseBypassMixingDetail({
    meanBypassRatioPct: 34.62,
    meanMixingSpreadK: 0.9,
    meanEvapLeavingTempC: 6.5,
    meanHeaderSupplyTempC: 7.4,
    meanHeaderReturnTempC: 9.1,
    runningChillerCount: 2,
    stoppedUnisolatedChillerCount: 2,
    unisolatedBranchCount: 4,
    wastedPumpPowerKw: 2.4,
    chillerLiftPenaltyKw: 5.8,
    wastedPowerKw: 8.2,
    estimatedAnnualWasteKwh: 19680,
    estimatedAnnualWasteCny: 15350.4,
    estimatedRetrofitCostCny: 18000,
    staticPaybackMonths: 14.1,
  });
  assert.ok(parsed);
  assert.equal(parsed.meanBypassRatioPct, 34.62);
  assert.equal(parsed.staticPaybackMonths, 14.1);
  assert.equal(parsed.estimatedRetrofitCostCny, 18000);

  assert.equal(parseBypassMixingDetail(null), null);
  assert.equal(parseBypassMixingDetail([]), null);
  assert.equal(parseBypassMixingDetail({ meanBypassRatioPct: 30 }), null);
  assert.equal(parseBypassMixingDetail({
    meanBypassRatioPct: Number.NaN,
    meanMixingSpreadK: 0.9,
    meanEvapLeavingTempC: 6.5,
    meanHeaderSupplyTempC: 7.4,
    meanHeaderReturnTempC: 9.1,
    runningChillerCount: 2,
    stoppedUnisolatedChillerCount: 2,
    unisolatedBranchCount: 4,
    wastedPumpPowerKw: 2.4,
    chillerLiftPenaltyKw: 5.8,
    wastedPowerKw: 8.2,
    estimatedAnnualWasteKwh: 19680,
    estimatedAnnualWasteCny: 15350.4,
    estimatedRetrofitCostCny: 18000,
    staticPaybackMonths: 14.1,
  }), null);
});

test('bypass mixing state and outcome sentences cover every status and reason without exposing raw codes', () => {
  const detail = parseBypassMixingDetail({
    meanBypassRatioPct: 34.62,
    meanMixingSpreadK: 0.9,
    meanEvapLeavingTempC: 6.5,
    meanHeaderSupplyTempC: 7.4,
    meanHeaderReturnTempC: 9.1,
    runningChillerCount: 2,
    stoppedUnisolatedChillerCount: 2,
    unisolatedBranchCount: 4,
    wastedPumpPowerKw: 2.4,
    chillerLiftPenaltyKw: 5.8,
    wastedPowerKw: 8.2,
    estimatedAnnualWasteKwh: 19680,
    estimatedAnnualWasteCny: 15350.4,
    estimatedRetrofitCostCny: 18000,
    staticPaybackMonths: 14.1,
  });
  assert.ok(detail);
  const base: Omit<BypassMixingOutcomeSummary, 'status'> = {
    rule: {
      windowMinutes: 30,
      operatingGates: { minimumOperatingShare: 0.7 },
      parameters: { minimumBypassRatio: 0.12 },
    },
    window: { operatingMinutes: 25 },
    unisolatedBranchCount: 4,
    detail,
  };

  assert.equal(bypassMixingState(undefined), 'unknown');
  assert.equal(bypassMixingState(finding('b1', '2026-12-01T01:00:00Z')), 'off');
  assert.equal(bypassMixingState(finding('b1', '2026-12-01T01:00:00Z'), { status: 'CLEAR' }), 'normal');
  assert.equal(bypassMixingState(undefined, { status: 'FINDING' }), 'off');
  assert.equal(bypassMixingState(undefined, { status: 'ONGOING' }), 'off');
  assert.equal(bypassMixingState(finding('b1', '2026-12-01T01:00:00Z'), { status: 'NOT_OPERATING' }), 'unknown');
  assert.equal(bypassMixingState(finding('b1', '2026-12-01T01:00:00Z'), { status: 'NOT_APPLICABLE' }), 'unknown');

  const cases: Array<[BypassMixingOutcomeSummary, string]> = [
    [
      { ...base, status: 'FINDING' },
      '最近 30 分钟里部分运行 25 分钟，平均混水比例 34.6%，超出阈值 12%，已记为诊断结论。',
    ],
    [
      { ...base, status: 'FINDING', detail: null },
      '最近 30 分钟检测到停机支路混水超出阈值 12%，已记为诊断结论。',
    ],
    [
      { ...base, status: 'ONGOING' },
      '最近 30 分钟里部分运行 25 分钟，平均混水比例 34.6%，仍超出阈值 12%，问题仍在持续，24 小时内不重复记录。',
    ],
    [
      { ...base, status: 'ONGOING', detail: null },
      '检测到停机支路混水仍超出阈值 12%，问题仍在持续，24 小时内不重复记录。',
    ],
    [
      { ...base, status: 'CLEAR', detail: { ...detail, meanBypassRatioPct: 5.2 } },
      '最近 30 分钟里部分运行 25 分钟，平均混水比例 5.2%，未持续超出阈值 12%。',
    ],
    [
      { ...base, status: 'CLEAR', reason: 'ALL_CHILLERS_RUNNING', detail: null },
      '最近 30 分钟内冷机全部处于运行状态，不存在停机支路混水风险。',
    ],
    [
      { ...base, status: 'CLEAR', detail: null },
      '最近 30 分钟评估完成，未发现停机支路明显混水。',
    ],
    [
      { ...base, status: 'NOT_OPERATING', reason: 'NO_PARTIAL_OPERATION', detail: null },
      '最近 30 分钟内没有出现部分冷机运行、部分停机的运行状态，不判断混水。',
    ],
    [
      { ...base, status: 'NOT_OPERATING', reason: 'INSUFFICIENT_OPERATING_SHARE', window: { operatingMinutes: 12 } },
      '最近 30 分钟里部分冷机运行 12 分钟，不足 70%，不判断混水。',
    ],
    [
      { ...base, status: 'NOT_OPERATING', reason: 'OUTSIDE_SCHEDULE', detail: null },
      '当前不在站点计划运行时段，不判断停机支路混水。',
    ],
    [
      { ...base, status: 'NOT_OPERATING', reason: 'EXCEPTION_CLOSED', detail: null },
      '当前不在适用运行时段，不判断停机支路混水。',
    ],
    [
      { ...base, status: 'NOT_APPLICABLE', reason: 'INSUFFICIENT_UNISOLATED_PARALLEL_CHILLERS', unisolatedBranchCount: 1, detail: null },
      '未隔离并行冷机不足 2 台，暂不适用本规则。',
    ],
    [
      { ...base, status: 'NOT_APPLICABLE', reason: 'MISSING_LOOP_TEMPERATURES', detail: null },
      '缺少总管供回水温度测点，暂无法评估停机支路混水。',
    ],
    [
      { ...base, status: 'NOT_APPLICABLE', reason: 'MISSING_EVAP_LEAVING_TEMP', detail: null },
      '缺少运行冷机出水温度测点，暂无法评估停机支路混水。',
    ],
    [
      { ...base, status: 'NOT_APPLICABLE', reason: 'CHILLER_STATE_UNKNOWN', detail: null },
      '部分冷机运行状态不明，暂无法评估停机支路混水。',
    ],
    [
      { ...base, status: 'NOT_APPLICABLE', reason: 'MISSING_BYPASS_EVIDENCE', detail: null },
      '近期缺少有效的供回水或冷机出水温度记录，暂无法评估停机支路混水。',
    ],
    [
      { ...base, status: 'NOT_APPLICABLE', reason: 'INVALID_WINDOW', detail: null },
      '诊断窗口配置异常，暂无法评估停机支路混水。',
    ],
    [
      { ...base, status: 'NOT_APPLICABLE', reason: 'FUTURE_INTERNAL_CODE', detail: null },
      '当前站点暂不满足停机支路混水评估条件。',
    ],
  ];

  for (const [summary, expected] of cases) {
    const sentence = bypassMixingOutcomeSentence(summary);
    assert.equal(sentence, expected);
    if (summary.reason) {
      assert.ok(!sentence.includes(summary.reason), `raw reason leaked: ${sentence}`);
    }
    assert.ok(!sentence.includes(summary.status), `raw status leaked: ${sentence}`);
  }
});
