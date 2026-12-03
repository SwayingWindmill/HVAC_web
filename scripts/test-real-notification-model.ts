import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkOrder } from '../apps/hvac-web/src/api/work-orders.ts';
import type { Alarm } from '../apps/hvac-web/src/features/alarms/alarm-api.ts';
import type { Command } from '../apps/hvac-web/src/features/control/command-api.ts';
import {
  buildNotifications,
  EMPTY_READ_STATE,
  filterNotifications,
  groupByDay,
  isUnread,
  markAllRead,
  markOneRead,
  parseReadState,
} from '../apps/hvac-web/src/features/notifications/notification-model.ts';

const ME = 'principal-me';

const alarm = (patch: Partial<Alarm>): Alarm => ({
  alarmId: 'a1', siteId: 's', deviceId: 'd1', alarmType: 't', title: '冷却水供水温度过高', summary: '', condition: 'ACTIVE',
  currentSeverity: 'CRITICAL', peakSeverity: 'CRITICAL', occurrenceCount: 1,
  firstOccurredAt: '2026-12-03T01:38:00Z', lastOccurredAt: '2026-12-03T01:38:00Z', timeline: [], version: 1, ...patch,
} as Alarm);

const order = (patch: Partial<WorkOrder>): WorkOrder => ({
  schemaVersion: 1, workOrderId: 'w1', tenantId: 't', siteId: 's', title: '冷冻水旁通阀卡滞检查', description: '',
  priority: 'MEDIUM', status: 'OPEN', sourceReferences: [], tasks: { total: 0, completed: 0, blocked: 0 }, noteCount: 0,
  attachmentCount: 0, completionEvidence: [], version: 2, createdAt: '2026-12-03T01:00:00Z', updatedAt: '2026-12-03T01:12:00Z',
  timeline: [
    { operation: 'CREATE', toStatus: 'OPEN', reason: '', actorType: 'PRINCIPAL', actorId: 'x', occurredAt: '2026-12-03T01:00:00Z', version: 1 },
    { operation: 'ASSIGN', toStatus: 'OPEN', reason: '', actorType: 'PRINCIPAL', actorId: 'x', assigneeId: ME, occurredAt: '2026-12-03T01:12:00Z', version: 2 },
  ],
  assigneeId: ME, ...patch,
} as WorkOrder);

const command = (patch: Partial<Command>): Command => ({
  commandId: 'c1', siteId: 's', deviceId: 'd', pointId: 'p', capability: 'SETPOINT', status: 'AWAITING_APPROVAL', risk: 'MEDIUM',
  approvalPolicy: 'SINGLE_APPROVER', approvalCount: 0, requiredApprovalCount: 1, parameters: { value: 6.5 }, transitions: [],
  createdAt: '2026-12-03T01:31:00Z', updatedAt: '2026-12-03T01:31:00Z', ...patch,
} as Command);

const context = {
  principalId: ME,
  deviceName: () => '1 号冷却塔',
  commandTitle: () => ({ title: '冷冻水出水设定 → 6.5 °C', target: '1 号冷机' }),
};

test('the feed merges alarms, work orders and commands newest first, and links each to the page that owns it', () => {
  const items = buildNotifications({
    activeAlarms: [alarm({})],
    clearedAlarms: [],
    workOrders: [order({})],
    commands: [command({}), command({ commandId: 'c2', status: 'SUCCEEDED' })],
  }, context);
  assert.deepEqual(items.map((item) => [item.source, item.event, item.to, item.inspect]), [
    ['alarm', '开始', '/operations/alarms', 'a1'],
    ['command', '待审批', '/operations/control', 'c1'],
    ['work', '分配给当前账号', '/operations/work-center', 'w1'],
  ]);
  assert.deepEqual(items[0]?.facts, ['1 号冷却塔', '未确认']);
  assert.equal(items[2]?.mine, true);
  // A command that worked is not news; only those waiting on a person or that did not take effect are listed.
  assert.ok(!items.some((item) => item.inspect === 'c2'));
});

test('alarms of the same name cleared in the same minute are one item that says how many', () => {
  const cleared = [1, 2, 3].map((n) => alarm({ alarmId: `g${n}`, title: '读数长时间没有更新', condition: 'CLEARED', currentSeverity: 'MINOR', clearedAt: `2026-12-03T00:51:0${n}Z` }));
  const items = buildNotifications({ activeAlarms: [], clearedAlarms: cleared, workOrders: [], commands: [] }, context);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.title, '读数长时间没有更新（同时恢复 3 条）');
  assert.equal(items[0]?.event, '恢复');
  assert.equal(items[0]?.level, 'info');
});

test('a new event on the same work order is unread again; opening one item reads only that item', () => {
  const first = buildNotifications({ activeAlarms: [], clearedAlarms: [], workOrders: [order({})], commands: [] }, context);
  const read = markOneRead(EMPTY_READ_STATE, first[0]!.key);
  assert.equal(isUnread(first[0]!, read), false);
  const started = order({ version: 3, timeline: [...order({}).timeline, { operation: 'START', toStatus: 'IN_PROGRESS', reason: '', actorType: 'PRINCIPAL', actorId: 'x', occurredAt: '2026-12-03T02:00:00Z', version: 3 }] });
  const next = buildNotifications({ activeAlarms: [], clearedAlarms: [], workOrders: [started], commands: [] }, context);
  assert.equal(next[0]?.event, '开始处理');
  assert.equal(isUnread(next[0]!, read), true);
});

test('marking all read covers every item even when the server clock runs ahead of the browser', () => {
  const items = [{ at: '2026-12-03T02:00:00Z' }, { at: '2026-12-03T01:00:00Z' }];
  const state = markAllRead(items, Date.parse('2026-12-03T01:59:00Z'));
  assert.equal(state.seenUntil, '2026-12-03T02:00:00.000Z');
  assert.ok(items.every((item) => !isUnread({ ...item, key: 'k' }, state)));
  assert.ok(isUnread({ key: 'k', at: '2026-12-03T02:00:01Z' }, state));
});

test('stored read state that is missing or damaged reads as nothing read', () => {
  assert.deepEqual(parseReadState(null), EMPTY_READ_STATE);
  assert.deepEqual(parseReadState('{oops'), EMPTY_READ_STATE);
  assert.deepEqual(parseReadState('{"seenUntil":"not a time","opened":[1,"a"]}'), { seenUntil: null, opened: ['a'] });
});

test('views filter unread and assigned items; days group in the Site time zone', () => {
  const items = buildNotifications({ activeAlarms: [alarm({})], clearedAlarms: [], workOrders: [order({})], commands: [] }, context);
  const state = markOneRead(EMPTY_READ_STATE, items[0]!.key);
  assert.deepEqual(filterNotifications(items, 'unread', state).map((item) => item.source), ['work']);
  assert.deepEqual(filterNotifications(items, 'mine', state).map((item) => item.source), ['work']);
  const shanghai = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
  const dayOf = (ms: number) => shanghai.format(new Date(ms));
  const groups = groupByDay([{ at: '2026-12-03T01:00:00Z' }, { at: '2026-12-02T16:30:00Z' }, { at: '2026-12-02T15:00:00Z' }, { at: '2026-11-20T00:00:00Z' }], Date.parse('2026-12-03T02:00:00Z'), dayOf);
  assert.deepEqual(groups.map((group) => [group.label, group.items.length]), [['今天', 2], ['昨天', 1], ['更早', 1]]);
});
