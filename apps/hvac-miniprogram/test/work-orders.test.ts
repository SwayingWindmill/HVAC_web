import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Alarm } from '../miniprogram/lib/alarms.ts';
import { claimAlarm } from '../miniprogram/lib/alarm-api.ts';
import { createGateway, type ChunkedTransport, type Transport, type TransportRequest } from '../miniprogram/lib/gateway.ts';
import { alarmWorkOrders, createAlarmWorkOrder } from '../miniprogram/lib/work-order-api.ts';
import { alarmWorkOrderDraft, draftProblem, presentWorkOrders, PRIORITY_OPTIONS, type WorkOrder } from '../miniprogram/lib/work-orders.ts';

// Recorded for the web's browser tests (see alarms.test.ts and the web's work order tests).
const [active] = JSON.parse(readFileSync(new URL('../../hvac-web/e2e/fixtures/alarms.json', import.meta.url), 'utf8')) as Alarm[];
const recorded = JSON.parse(readFileSync(new URL('../../hvac-web/e2e/fixtures/work-orders.json', import.meta.url), 'utf8')) as WorkOrder[];

const noStreams: ChunkedTransport = () => { throw new Error('not used'); };

/** A Gateway that records each request and answers it with `answer`. */
function recording(answer: (request: TransportRequest) => unknown) {
  const seen: TransportRequest[] = [];
  const transport: Transport = async (request) => { seen.push(request); return { statusCode: 200, data: answer(request) }; };
  let token: string | null = 'session-1';
  const gateway = createGateway({
    origin: 'https://hvac.example.test', transport, chunked: noStreams,
    session: { get: () => token, set: (value) => { token = value; }, clear: () => { token = null; } }, onSignedOut: () => {},
  });
  return { gateway, seen };
}

test('建工单 opens as the web\'s does: the device and alarm title, as urgent as the alarm, its explanation as the description', () => {
  assert.deepEqual(alarmWorkOrderDraft(active, 'C 机组电表'), {
    title: 'C 机组电表：冷冻水回水温度过低',
    priority: 'HIGH',
    description: '冷机运行且负荷不少于 360 kW 时，回水温度持续 5 分钟不高于 10.5°C。',
  });
  assert.equal(alarmWorkOrderDraft(active, null).title, '冷冻水回水温度过低');
  assert.equal(alarmWorkOrderDraft({ ...active, currentSeverity: 'CRITICAL' }, null).priority, 'URGENT');
  assert.equal(alarmWorkOrderDraft({ ...active, currentSeverity: 'INFO' }, null).priority, 'LOW');
  assert.deepEqual(PRIORITY_OPTIONS.map((option) => option.label), ['紧急', '高', '中', '低']);
});

test('a draft goes only with a title and a description within the Work Order owner\'s limits', () => {
  const draft = alarmWorkOrderDraft(active, null);
  assert.equal(draftProblem(draft), '');
  assert.equal(draftProblem({ ...draft, title: '  ' }), '请填写标题。');
  assert.match(draftProblem({ ...draft, description: '\n' }), /^请写下要做什么/);
  // 86 Chinese characters are 258 UTF-8 bytes, past the 256 the owner takes; 85 are within.
  assert.equal(draftProblem({ ...draft, title: '冷'.repeat(85) }), '');
  assert.equal(draftProblem({ ...draft, title: '冷'.repeat(86) }), '标题太长了，最多约 85 个字。');
  assert.equal(draftProblem({ ...draft, description: '冷'.repeat(1366) }), '说明太长了，最多约 1300 个字。');
});

test('the alarm\'s work orders are listed newest first with their status, finished ones greyed', () => {
  const rows = presentWorkOrders([
    { ...recorded[0], workOrderId: 'old', status: 'COMPLETED', createdAt: '2026-10-01T01:00:00Z' },
    { ...recorded[0], workOrderId: 'new', status: 'IN_PROGRESS', createdAt: '2026-10-02T01:00:00Z' },
  ]);
  assert.deepEqual(rows.map((row) => [row.workOrderId, row.status, row.done]), [['new', '处理中', false], ['old', '已完成', true]]);
  assert.deepEqual(presentWorkOrders([]), []);
});

test('由我处理 assigns the alarm to me at the version it was read, with a key so a retry counts once', async () => {
  const { gateway, seen } = recording(() => ({ data: { ...active, assigneeId: 'me', version: active.version + 1 } }));
  const claimed = await claimAlarm(gateway, active, 'me', 'claim-1');
  assert.equal(claimed.assigneeId, 'me');
  assert.deepEqual([seen[0].method, seen[0].url, seen[0].data, seen[0].header['Idempotency-Key']], [
    'POST', `https://hvac.example.test/api/v1/alarms/${active.alarmId}/assign`,
    { expectedVersion: active.version, assigneeId: 'me', reason: '由我负责' }, 'claim-1',
  ]);
});

test('work orders are read and raised from the alarm on its Site, as the web does', async () => {
  const { gateway, seen } = recording((request) => (request.method === 'GET' ? { schemaVersion: 1, items: recorded, nextCursor: null, hasMore: false } : recorded[0]));
  assert.equal((await alarmWorkOrders(gateway, 'site 1', active.alarmId)).length, recorded.length);
  assert.equal(seen[0].url, `https://hvac.example.test/api/v1/sites/site%201/work-orders?sourceDomain=ALARM&sourceRef=${active.alarmId}&limit=20`);

  await createAlarmWorkOrder(gateway, 'site 1', active.alarmId, { title: ' 标题 ', priority: 'HIGH', description: ' 说明 ' }, 'work-order-1');
  assert.deepEqual([seen[1].method, seen[1].url, seen[1].header['Idempotency-Key']], ['POST', 'https://hvac.example.test/api/v1/sites/site%201/work-orders', 'work-order-1']);
  assert.deepEqual(seen[1].data, {
    title: '标题', description: '说明', priority: 'HIGH',
    sourceReferences: [{ domain: 'ALARM', resourceId: active.alarmId, relationship: 'ORIGIN' }],
    assigneeId: null, teamId: null, scheduledStart: null, dueAt: null,
  });
});
