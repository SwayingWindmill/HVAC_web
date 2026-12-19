import assert from 'node:assert/strict';
import test from 'node:test';
import {
  commissioningSummary,
  formatCommissioningChecklist,
  formatCommissioningWindowLabel,
  parseCommissioningInspection,
  sortCommissioningChecks,
  toPlainOperatorText,
} from '../apps/hvac-web/src/features/diagnostics/commissioning-model.ts';
import { parseDoctorArgs, runDoctorCli } from './site-commissioning-doctor.ts';

const SAMPLE_PAYLOAD = {
  id: '01a14000-9000-7000-8000-000000000001',
  tenantId: '018f3d00-0000-7000-8000-000000000001',
  siteId: '01a14000-1000-7000-8000-000000000001',
  windowFrom: '2026-12-18T00:00:00Z',
  windowTo: '2026-12-19T00:00:00Z',
  overallStatus: 'FAIL',
  createdAt: '2026-12-19T00:01:00Z',
  checks: [
    {
      code: 'WIRELESS_PROBE_DEGRADED',
      title: '无线与室温探头健康核对',
      status: 'PASS',
      summary: '已检查 2 支无线或室内温度探头，通信、数值与电量均正常。',
      checkedCount: 2,
      findings: [],
    },
    {
      code: 'ENERGY_COUNTER_STUCK',
      title: '电表累计电量与功率积分核对',
      status: 'WARN',
      summary: '发现 1 块电表累计电量与功率积分存在异常，请核对表计配置。',
      checkedCount: 2,
      findings: [
        {
          code: 'COUNTER_RATIO_SUSPECT',
          severity: 'WARN',
          subjectLabel: 'meter-uid4',
          locationHint: '设备 meter-uid4 · Modbus-RTU · 从站地址 4 · 测点 energy_total',
          message: '电表「meter-uid4」累计电量增量与功率积分比值为 0.12，疑似倍率配置错误。',
          action: '请核对配电柜内该电表互感器倍率与后台采集系数。',
          measuredValue: 0.12,
          unit: '倍',
        },
      ],
    },
    {
      code: 'SUPPLY_RETURN_REVERSED',
      title: '供回水温度探头核对',
      status: 'INSUFFICIENT_ACTIVITY',
      summary: '冷机稳态运行时间不足 15 分钟，暂无法判定温度探头是否接反。',
      checkedCount: 1,
      findings: [],
    },
    {
      code: 'METER_SLAVE_MISMATCH',
      title: '电表与机组接线核对',
      status: 'FAIL',
      summary: '发现 1 组电表与机组对应关系疑似接反，请现场核对。',
      checkedCount: 2,
      findings: [
        {
          code: 'METER_SLAVE_MISMATCH',
          severity: 'FAIL',
          subjectLabel: 'A 机组',
          peerLabel: 'B 机组',
          locationHint: '设备 meter-uid4 · 从站地址 4 ↔ 设备 meter-uid3 · 从站地址 3',
          message: 'A 机组启停时自身电表功率几乎无联动，反而与 B 机组电表高度同步。',
          action: '请到配电柜核对两块电表的表号与从站地址。',
          peerCorrelation: 0.94,
          measuredValue: 84.0,
          unit: 'kW',
        },
      ],
    },
  ],
};

test('commissioning inspection parses strictly and rejects invalid shapes', () => {
  const parsed = parseCommissioningInspection(SAMPLE_PAYLOAD);
  assert.equal(parsed.overallStatus, 'FAIL');
  assert.equal(parsed.checks.length, 4);

  assert.throws(() => parseCommissioningInspection({ ...SAMPLE_PAYLOAD, overallStatus: 'BROKEN' }));
  assert.throws(() => parseCommissioningInspection({ ...SAMPLE_PAYLOAD, id: 'not-a-uuid' }));
  assert.throws(() => parseCommissioningInspection({ ...SAMPLE_PAYLOAD, checks: [{ code: 'UNKNOWN' }] }));
});

test('checks sort FAIL -> WARN -> INSUFFICIENT_ACTIVITY -> PASS and summarize accurately', () => {
  const parsed = parseCommissioningInspection(SAMPLE_PAYLOAD);
  const ordered = sortCommissioningChecks(parsed.checks);
  assert.deepEqual(ordered.map((c) => c.status), ['FAIL', 'WARN', 'INSUFFICIENT_ACTIVITY', 'PASS']);

  const summary = commissioningSummary(parsed);
  assert.equal(summary.failCount, 1);
  assert.equal(summary.warnCount, 1);
  assert.equal(summary.insufficientCount, 1);
  assert.equal(summary.passCount, 1);
  assert.equal(summary.findingCount, 2);
  assert.match(summary.headline, /1 项异常/);
});

test('plain operator formatting leaks neither raw snake_case codes nor UUIDs', () => {
  const parsed = parseCommissioningInspection(SAMPLE_PAYLOAD);
  const checklist = formatCommissioningChecklist(parsed);
  assert.equal(/\b[A-Z0-9]+_[A-Z0-9_]+\b/u.test(checklist), false);
  assert.equal(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/iu.test(checklist), false);
  assert.match(checklist, /电表与机组接线核对/);
  assert.match(checklist, /从站地址 4/);

  const sanitized = toPlainOperatorText('异常 METER_SLAVE_MISMATCH 涉及 01a14000-3000-7000-8000-000000000001');
  assert.equal(sanitized.includes('METER_SLAVE_MISMATCH'), false);
  assert.equal(sanitized.includes('01a14000-3000-7000-8000-000000000001'), false);
});

test('headline omits zero warnings and window label derives from span', () => {
  const failOnly = parseCommissioningInspection({
    ...SAMPLE_PAYLOAD,
    checks: SAMPLE_PAYLOAD.checks.map((c) => (c.status === 'WARN' ? { ...c, status: 'PASS', findings: [] } : c)),
  });
  const summary = commissioningSummary(failOnly);
  assert.equal(summary.failCount, 1);
  assert.equal(summary.warnCount, 0);
  assert.equal(summary.headline.includes('0 项需注意'), false);
  assert.match(summary.headline, /1 项异常/);

  assert.equal(formatCommissioningWindowLabel('2026-12-18T00:00:00Z', '2026-12-19T00:00:00Z'), '最近 24 小时');
  assert.equal(formatCommissioningWindowLabel('2026-12-17T00:00:00Z', '2026-12-19T00:00:00Z'), '最近 2 天');
  assert.equal(formatCommissioningWindowLabel('2026-12-19T00:00:00Z', '2026-12-19T06:00:00Z'), '最近 6 小时');
  assert.equal(formatCommissioningWindowLabel('2026-12-19T00:00:00Z', '2026-12-19T01:30:00Z'), '最近 1.5 小时');
  assert.equal(formatCommissioningWindowLabel('bad', '2026-12-19T00:00:00Z'), '体检时段');
});

test('doctor CLI argument validation rejects bad flags and sends Origin on cookie inspect', async () => {
  const args = parseDoctorArgs(['--site', '01a14000-1000-7000-8000-000000000001', '--base-url', 'https://ops.example.com/subpath/', '--inspect', '--json'], {});
  assert.equal(args.inspect, true);
  assert.equal(args.json, true);
  assert.equal(args.baseUrl, 'https://ops.example.com');

  let seenUrl = '';
  let seenOrigin = '';
  const fakeFetch: typeof fetch = async (input, init) => {
    seenUrl = String(input);
    const headers = init?.headers;
    if (headers && !(headers instanceof Headers) && !Array.isArray(headers)) {
      seenOrigin = headers.Origin ?? '';
    }
    return new Response(JSON.stringify(SAMPLE_PAYLOAD), { status: 201, headers: { 'Content-Type': 'application/json' } });
  };
  await runDoctorCli(args, { HVAC_API_COOKIE: 'sid=abc' }, fakeFetch);
  assert.equal(seenUrl, 'https://ops.example.com/api/v1/sites/01a14000-1000-7000-8000-000000000001/commissioning/inspect');
  assert.equal(seenOrigin, 'https://ops.example.com');

  assert.throws(() => parseDoctorArgs([], {}));
  assert.throws(() => parseDoctorArgs(['--site', 'invalid'], {}));
  assert.throws(() => parseDoctorArgs(['--site', '01a14000-1000-7000-8000-000000000001', '--bogus'], {}));
  assert.throws(() => parseDoctorArgs(['--site', '01a14000-1000-7000-8000-000000000001', '--base-url', 'ftp://bad'], {}));
});
