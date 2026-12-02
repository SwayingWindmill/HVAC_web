import assert from 'node:assert/strict';
import test from 'node:test';
import { bySeverity, overviewStatus } from '../apps/hvac-web/src/features/overview/overview-model.ts';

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
