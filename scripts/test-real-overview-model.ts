import assert from 'node:assert/strict';
import test from 'node:test';
import { bySeverity, monthSavings, overviewStatus } from '../apps/hvac-web/src/features/overview/overview-model.ts';

test('the status row says nothing while the list loads, and never claims all clear when a source failed', () => {
  assert.equal(overviewStatus([], { pending: true, failed: [] }), null);
  assert.deepEqual(overviewStatus([], { pending: false, failed: [] }), { tone: 'normal', text: '没有需要处理的事项' });
  assert.deepEqual(overviewStatus([], { pending: false, failed: ['告警'] }), {
    tone: 'warning',
    text: '暂时无法读取告警，无法确认是否有事项要处理',
  });
});

test('the status row counts what waits, names the urgent ones, and leads with the most severe item', () => {
  const items = [
    { level: 'minor' as const, title: '冷却塔进水温度 1 数据不可信' },
    { level: 'critical' as const, title: '运行机组冷冻水出水温度过低' },
    { level: 'major' as const, title: 'C 机组电表：读数中断' },
  ];
  assert.deepEqual(overviewStatus(items, { pending: false, failed: [] }), {
    tone: 'critical',
    text: '3 项需要处理，1 项紧急 · 运行机组冷冻水出水温度过低',
  });
  assert.deepEqual(overviewStatus(items.slice(0, 1), { pending: false, failed: [] }), {
    tone: 'minor',
    text: '1 项需要处理 · 冷却塔进水温度 1 数据不可信',
  });
  assert.deepEqual(bySeverity(items).map((item) => item.level), ['critical', 'major', 'minor']);
});

test('the month savings read 暂无 with the reason instead of a zero until a day is verified', () => {
  const nothing = { days: 0, unpricedHours: 0, avoidedKWh: 0, avoidedCost: 0, plantKWh: 0 };
  assert.deepEqual(monthSavings({ pending: true, failed: false, totals: undefined, reporting: [] }), { state: 'pending', reason: '读取中' });
  assert.deepEqual(monthSavings({ pending: false, failed: true, totals: undefined, reporting: [] }), { state: 'none', reason: '暂无，节能统计暂不可用' });
  assert.deepEqual(monthSavings({ pending: false, failed: false, totals: nothing, reporting: [] }), { state: 'none', reason: '暂无，还没有在统计的节能措施' });
  assert.deepEqual(
    monthSavings({ pending: false, failed: false, totals: nothing, reporting: [{ baseline: { trusted: true } }, { baseline: { trusted: false } }] }),
    { state: 'none', reason: '暂无，对比基线不可靠' },
  );
  assert.deepEqual(
    monthSavings({ pending: false, failed: false, totals: nothing, reporting: [{ baseline: { trusted: true } }] }),
    { state: 'none', reason: '暂无，措施实施满 24 小时后次日出结果' },
  );
});

test('a verified month gives the saving, the electricity avoided and the rate against what the plant would have used', () => {
  const saved = monthSavings({
    pending: false,
    failed: false,
    totals: { days: 6, unpricedHours: 2, avoidedKWh: 373, avoidedCost: 309, plantKWh: 3357 },
    reporting: [],
  });
  assert.equal(saved.state, 'verified');
  if (saved.state !== 'verified') return;
  assert.equal(saved.avoidedCost, 309);
  assert.equal(saved.avoidedKWh, 373);
  assert.equal(saved.days, 6);
  assert.equal(saved.unpricedHours, 2);
  assert.ok(saved.rate !== null && Math.abs(saved.rate - 373 / 3730) < 1e-12);
  const idle = monthSavings({ pending: false, failed: false, totals: { days: 1, unpricedHours: 0, avoidedKWh: 0, avoidedCost: 0, plantKWh: 0 }, reporting: [] });
  assert.equal(idle.state === 'verified' ? idle.rate : 'not verified', null);
});
