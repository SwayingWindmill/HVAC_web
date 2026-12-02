import assert from 'node:assert/strict';
import test from 'node:test';
import { dueBucket, dueLabel, groupByDue, inOpenView, pageOf, sortQueue } from '../apps/hvac-web/src/features/work-orders/work-order-queue.ts';

const TZ = 'Asia/Shanghai';
// 2026-12-01 16:00 at the Site (a Tuesday).
const NOW = Date.parse('2026-12-01T08:00:00Z');
const order = (id: string, patch: Record<string, unknown>) => ({
  id, status: 'OPEN', priority: 'MEDIUM', dueAt: undefined, assigneeId: undefined,
  createdAt: '2026-11-30T00:00:00Z', updatedAt: '2026-11-30T00:00:00Z', ...patch,
}) as { id: string; status: 'OPEN'; priority: 'MEDIUM'; dueAt?: string; assigneeId?: string; createdAt: string; updatedAt: string };

test('due groups follow the Site calendar: overdue, today, the next 7 days, later, none', () => {
  assert.equal(dueBucket(order('a', { dueAt: '2026-12-01T07:00:00Z' }), NOW, TZ), 'overdue');
  assert.equal(dueBucket(order('a', { dueAt: '2026-12-01T15:30:00Z' }), NOW, TZ), 'today'); // 23:30 at the Site
  assert.equal(dueBucket(order('a', { dueAt: '2026-12-01T16:30:00Z' }), NOW, TZ), 'week'); // 00:30 tomorrow at the Site
  assert.equal(dueBucket(order('a', { dueAt: '2026-12-20T00:00:00Z' }), NOW, TZ), 'later');
  assert.equal(dueBucket(order('a', {}), NOW, TZ), 'none');
});

test('due times read the way people say them', () => {
  assert.equal(dueLabel(order('a', { dueAt: '2026-12-01T07:40:00Z' }), NOW, TZ), '超期 20 分钟');
  assert.equal(dueLabel(order('a', { dueAt: '2026-12-01T03:00:00Z' }), NOW, TZ), '超期 5 小时');
  assert.equal(dueLabel(order('a', { dueAt: '2026-11-28T08:00:00Z' }), NOW, TZ), '超期 3 天');
  assert.equal(dueLabel(order('a', { dueAt: '2026-12-01T09:00:00Z' }), NOW, TZ), '今天 17:00');
  assert.equal(dueLabel(order('a', { dueAt: '2026-12-02T01:00:00Z' }), NOW, TZ), '明天 09:00');
  assert.equal(dueLabel(order('a', { dueAt: '2026-12-03T01:00:00Z' }), NOW, TZ), '周四');
  assert.equal(dueLabel(order('a', { dueAt: '2026-12-18T01:00:00Z' }), NOW, TZ), '12/18');
  assert.equal(dueLabel(order('a', {}), NOW, TZ), null);
  // A finished order is never overdue, whatever its due time.
  assert.equal(dueLabel(order('a', { status: 'COMPLETED', dueAt: '2026-11-28T08:00:00Z' }), NOW, TZ), '11/28');
});

test('the queue goes by due group, then priority and nearest due time; finished orders close the list newest first', () => {
  const sorted = sortQueue([
    order('done-late', { status: 'COMPLETED', updatedAt: '2026-12-01T07:00:00Z' }),
    order('none-urgent', { priority: 'URGENT' }),
    order('today-low', { priority: 'LOW', dueAt: '2026-12-01T12:00:00Z' }),
    order('today-high', { priority: 'HIGH', dueAt: '2026-12-01T14:00:00Z' }),
    order('overdue-low', { priority: 'LOW', dueAt: '2026-12-01T07:00:00Z' }),
    order('done-early', { status: 'CANCELLED', updatedAt: '2026-11-30T07:00:00Z' }),
  ], NOW, TZ);
  assert.deepEqual(sorted.map((item) => item.id), ['overdue-low', 'today-high', 'today-low', 'none-urgent', 'done-late', 'done-early']);
  assert.deepEqual(groupByDue(sorted, NOW, TZ).map((group) => [group.key, group.items.length]), [['overdue', 1], ['today', 2], ['none', 1], ['done', 2]]);
});

test('the view chips count unfinished orders only', () => {
  const blocked = order('b', { status: 'BLOCKED', assigneeId: 'me' });
  const closed = order('c', { status: 'COMPLETED', dueAt: '2026-11-01T00:00:00Z' });
  assert.equal(inOpenView('mine', blocked, 'me', NOW), true);
  assert.equal(inOpenView('blocked', blocked, 'me', NOW), true);
  assert.equal(inOpenView('unassigned', blocked, 'me', NOW), false);
  assert.equal(inOpenView('overdue', closed, 'me', NOW), false);
  assert.equal(inOpenView('open', closed, 'me', NOW), false);
});

test('a page number outside the list is clamped into range', () => {
  const items = Array.from({ length: 45 }, (_, index) => index);
  assert.equal(pageOf(items, 3, 20).items.length, 5);
  assert.equal(pageOf(items, 9, 20).page, 3);
  assert.equal(pageOf([], 2, 20).page, 1);
});
