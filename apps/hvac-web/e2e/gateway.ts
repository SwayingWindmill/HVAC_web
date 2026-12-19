import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Page, Request, Route } from '@playwright/test';
import { AssistantOwner } from './assistant-owner';

// A Platform Gateway stand-in for browser tests. Responses are recorded from the local
// stack (see fixtures/); writes are applied to in-memory alarms and work orders the way
// the owners apply them, so a test can follow an operator flow end to end.

const fixture = <T>(name: string): T => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')) as T;

type Json = Record<string, any>;

export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly body: Json | null;
  readonly csrfToken: string | undefined;
}

export const SITE_ID = '018f3e00-1000-7000-8000-000000000001';
export const principal = fixture<Json>('principal.json');
export const MY_ID: string = principal.principalId;

// The recording is one Site-local day of hourly energy (UTC+8). An hourly query gets those hours
// on every Site-local day it spans, so today, yesterday and a week read the same recorded day.
const RECORDED_DAY = Date.parse('2026-10-09T16:00:00Z');
const DAY_MS = 86_400_000;

// A device breakdown's sub-meter series move with the total.
function replayEnergy(series: Json, query: Json, recordedDay = RECORDED_DAY): Json {
  if (query.granularity !== 'hour') return series;
  const from = Date.parse(query.from);
  const to = Date.parse(query.to);
  const replay = (recorded: Json[]) => {
    const points: Json[] = [];
    for (let day = from; day < to; day += DAY_MS) {
      for (const point of recorded) {
        const shift = day - recordedDay;
        points.push({ ...point, periodStart: new Date(Date.parse(point.periodStart) + shift).toISOString(), periodEnd: new Date(Date.parse(point.periodEnd) + shift).toISOString() });
      }
    }
    return points;
  };
  const devices = series.devices?.map((device: Json) => ({ ...device, points: replay(device.points) }));
  return { ...series, points: replay(series.points), ...(devices ? { devices } : {}) };
}

// The recorded day's energy, and its cost for electricity, once for each day of the window.
function replayEnergyDays(series: Json, query: Json): Json {
  const total = series.points.reduce((sum: number, point: Json) => sum + point.energyKWh, 0);
  const priced = series.points.filter((point: Json) => point.cost);
  const periods = new Map<string, { energyKWh: number; amountCNY: number }>();
  for (const period of priced.flatMap((point: Json) => point.cost.periods)) {
    const entry = periods.get(period.periodCode) ?? { energyKWh: 0, amountCNY: 0 };
    periods.set(period.periodCode, { energyKWh: entry.energyKWh + period.energyKWh, amountCNY: entry.amountCNY + period.amountCNY });
  }
  const cost = priced.length === 0 ? undefined : {
    amountCNY: priced.reduce((sum: number, point: Json) => sum + point.cost.amountCNY, 0),
    unpricedKWh: priced.reduce((sum: number, point: Json) => sum + point.cost.unpricedKWh, 0),
    periods: Array.from(periods.entries()).map(([periodCode, entry]) => ({ periodCode, ...entry })),
  };
  const points: Json[] = [];
  for (let day = Date.parse(query.from); day < Date.parse(query.to); day += DAY_MS) {
    points.push({ periodStart: new Date(day).toISOString(), periodEnd: new Date(day + DAY_MS).toISOString(), energyKWh: total, ...(cost ? { cost } : {}) });
  }
  return { ...series, points };
}

// Recorded quarter-hours answer each window the page asks for; tests pin the page clock to the recording.
function replayDemand(recorded: Json, query: Json): Json {
  const { recordedAt: _recordedAt, ...response } = recorded;
  const from = Date.parse(query.from);
  const to = Date.parse(query.to);
  const buckets = recorded.buckets.filter((bucket: Json) => Date.parse(bucket.periodStart) >= from && Date.parse(bucket.periodStart) < to);
  return { ...response, buckets, metadata: { ...recorded.metadata, requestedFrom: query.from, requestedTo: query.to, returnedBuckets: buckets.length } };
}

// The weather station's recorded days of outdoor temperature, moved to start on the requested day.
function replayOutdoorDays(recorded: Json, query: Json): Json {
  const { recordedFrom, ...response } = recorded;
  const shift = Date.parse(query.from) - Date.parse(recordedFrom);
  const moved = (instant: string) => new Date(Date.parse(instant) + shift).toISOString();
  const buckets = response.buckets
    .map((bucket: Json) => ({ ...bucket, periodStart: moved(bucket.periodStart), periodEnd: moved(bucket.periodEnd) }))
    .filter((bucket: Json) => Date.parse(bucket.periodStart) < Date.parse(query.to));
  return { ...response, buckets, metadata: { ...response.metadata, requestedFrom: query.from, requestedTo: query.to, returnedBuckets: buckets.length } };
}

// A machine's recorded hours of power, moved onto the requested day.
function replayMachineHours(recorded: Json, query: Json): Json {
  const response = recorded.byDevice[query.deviceId];
  const shift = Date.parse(query.from) - Date.parse(recorded.recordedFrom);
  const moved = (instant: string) => new Date(Date.parse(instant) + shift).toISOString();
  return { ...response, buckets: response.buckets.map((bucket: Json) => ({ ...bucket, periodStart: moved(bucket.periodStart), periodEnd: moved(bucket.periodEnd) })) };
}

// Recorded device history moved onto the requested window so recent-24h charts match any test clock.
function replayDeviceHistory(recorded: Json, query: Json): Json {
  const shift = Date.parse(query.from) - Date.parse(recorded.metadata.requestedFrom);
  const moved = (instant: string) => new Date(Date.parse(instant) + shift).toISOString();
  const buckets = recorded.buckets
    .map((bucket: Json) => ({ ...bucket, periodStart: moved(bucket.periodStart), periodEnd: moved(bucket.periodEnd) }))
    .filter((bucket: Json) => Date.parse(bucket.periodStart) >= Date.parse(query.from) && Date.parse(bucket.periodStart) < Date.parse(query.to));
  return {
    ...recorded,
    deviceId: query.deviceId,
    buckets,
    metadata: { ...recorded.metadata, requestedFrom: query.from, requestedTo: query.to, returnedBuckets: buckets.length },
  };
}

const TREND_GRANULARITY_MS: Readonly<Record<string, number>> = {
  MINUTE: 60_000,
  FIVE_MINUTE: 5 * 60_000,
  QUARTER_HOUR: 15 * 60_000,
  HOUR: 3_600_000,
  DAY: 86_400_000,
};

// Synthesizes contract-valid aggregate buckets from asset-model + snapshots for multi-point trend queries.
function synthesizeTrendAggregate(assetModel: Json, snapshots: Json, query: Json): Json {
  const stepMs = TREND_GRANULARITY_MS[query.granularity] ?? 300_000;
  const fromMs = Date.parse(query.from);
  const toMs = Date.parse(query.to);
  const startFloor = Math.floor(fromMs / stepMs) * stepMs;
  const deviceSnapshot = snapshots.items.find((item: Json) => item.deviceId === query.deviceId)?.snapshot;
  const buckets: Json[] = [];

  for (const key of query.keys as string[]) {
    const point = assetModel.telemetryPoints.find(
      (candidate: Json) => candidate.reportingDeviceId === query.deviceId && candidate.pointCode === key,
    );
    if (!point) continue;
    const snapState = deviceSnapshot?.values?.find((val: Json) => val.key === key);
    const baseNumeric = typeof snapState?.value === 'number' ? snapState.value : point.unit === 'kW' ? 210 : point.unit === 'm3/h' ? 85 : 7.2;
    const baseString = typeof snapState?.value === 'string' ? snapState.value : 'RUNNING';

    let index = 0;
    for (let cursor = startFloor; cursor < toMs; cursor += stepMs) {
      const end = cursor + stepMs;
      if (end <= fromMs) continue;
      const periodStart = new Date(cursor).toISOString();
      const periodEnd = new Date(end).toISOString();
      const isGauge = (point.pointType === 'TELEMETRY' || point.pointType === 'SETTING') && point.valueType === 'NUMBER';
      const isState =
        point.pointType === 'STATE' ||
        ((point.pointType === 'TELEMETRY' || point.pointType === 'SETTING') &&
          (point.valueType === 'STRING' || point.valueType === 'BOOLEAN'));

      if (isGauge) {
        const wave = point.pointType === 'SETTING' ? 0 : Math.sin(index / 4) * (baseNumeric * 0.04 + 0.2);
        const avg = Number((baseNumeric + wave).toFixed(2));
        const min = point.pointType === 'SETTING' ? avg : Number((avg - Math.abs(baseNumeric * 0.02 + 0.1)).toFixed(2));
        const max = point.pointType === 'SETTING' ? avg : Number((avg + Math.abs(baseNumeric * 0.02 + 0.1)).toFixed(2));
        buckets.push({
          telemetryKey: key,
          pointId: point.id,
          pointRevision: point.revision ?? 1,
          pointType: point.pointType,
          unit: point.unit,
          periodStart,
          periodEnd,
          quality: { good: 2, partial: 0, estimated: 0, manual: 0, stale: 0, invalid: 0 },
          completeness: 1,
          gauge: { average: avg, minimum: min, maximum: max, first: avg, last: avg, sampleCount: 2 },
        });
      } else if (isState) {
        const stateVal = index >= 18 && index < 26 ? 'STOPPED' : baseString;
        buckets.push({
          telemetryKey: key,
          pointId: point.id,
          pointRevision: point.revision ?? 1,
          pointType: point.pointType === 'STATE' ? 'STATE' : point.pointType,
          unit: point.unit,
          periodStart,
          periodEnd,
          quality: { good: 2, partial: 0, estimated: 0, manual: 0, stale: 0, invalid: 0 },
          completeness: 1,
          state: {
            valueType: point.valueType,
            lastValue: stateVal,
            sampleCount: 2,
            changeCount: stateVal === baseString ? 0 : 1,
            stateCounts: [{ value: stateVal, count: 2 }],
          },
        });
      } else if (point.pointType === 'COUNTER') {
        const delta = Number((180 + Math.sin(index / 3) * 24).toFixed(2));
        buckets.push({
          telemetryKey: key,
          pointId: point.id,
          pointRevision: point.revision ?? 1,
          pointType: 'COUNTER',
          unit: point.unit,
          periodStart,
          periodEnd,
          quality: { good: 12, partial: 0, estimated: 0, manual: 0, stale: 0, invalid: 0 },
          completeness: 1,
          counter: {
            deltaSum: delta,
            deltaCount: 12,
            resetCount: 0,
            rolloverCount: 0,
            excludedTransitionCount: 0,
          },
        });
      }
      index += 1;
    }
  }

  return {
    schemaVersion: 1,
    tenantId: assetModel.tenantId,
    siteId: SITE_ID,
    deviceId: query.deviceId,
    buckets,
    metadata: {
      requestedFrom: query.from,
      requestedTo: query.to,
      granularity: query.granularity,
      timezone: query.timezone,
      qualityPolicy: query.qualityPolicy,
      projectionWatermark: query.to,
      returnedBuckets: buckets.length,
    },
  };
}

// Recorded findings are replayed as if the last diagnosis had just run.
function replayFindings(findings: Json[], now: string): Json[] {
  const shift = Date.parse(now) - Math.max(...findings.map((finding) => Date.parse(finding.evaluationTo)));
  const moved = (instant: string) => new Date(Date.parse(instant) + shift).toISOString();
  return findings.map((finding) => ({ ...finding, evaluationFrom: moved(finding.evaluationFrom), evaluationTo: moved(finding.evaluationTo), createdAt: moved(finding.createdAt) }));
}

/** Starting or stopping plant equipment is high risk at its base, as Command Governance assesses it. */
const HIGH_RISK: readonly string[] = ['START', 'STOP', 'START_UNIT_SEQUENCE', 'STOP_UNIT_SEQUENCE'];

function advance(command: Json, status: string, at: string) {
  command.transitions.push({
    ...(command.transitions.length ? { fromStatus: command.status } : {}),
    toStatus: status, reason: status, actorType: 'PRINCIPAL', occurredAt: at, version: command.transitions.length + 1,
  });
  command.status = status;
  command.updatedAt = at;
}

// The recorded forecast is replayed as if it had just been published.
function replayForecast(forecast: Json, now: string, scale = 1): Json {
  const shift = Date.parse(now) - Date.parse(forecast.snapshot.forecastOrigin);
  const moved = (instant: string) => new Date(Date.parse(instant) + shift).toISOString();
  const scaled = (value: number | null) => (value === null ? null : value * scale);
  return {
    snapshot: { ...forecast.snapshot, forecastOrigin: now },
    points: forecast.points.map((point: Json) => ({
      ...point,
      value: scaled(point.value),
      lower_bound: scaled(point.lower_bound),
      upper_bound: scaled(point.upper_bound),
      forecast_for: moved(point.forecast_for),
      forecast_origin: now,
    })),
  };
}

const INITIAL_ALARM_RULES = fixture<Json[]>('alarm-rules.json');

function digestAlarmRules(rules: readonly Json[]): string {
  return createHash('sha256').update(JSON.stringify(rules)).digest('hex');
}

function buildRuleDiffFields(before: Json, after: Json): string[] {
  const fields = [
    'title', 'alarmType', 'summary', 'severity', 'ruleKind', 'executionTarget', 'dependsOnRuleIds',
    'dependencyGate', 'actions', 'qualityPolicy', 'freshnessSeconds', 'triggerMode',
    'durationSeconds', 'repeatCount', 'raise', 'clear',
  ];
  return fields.filter((field) => JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null));
}

function findUnsupportedEdgeConditionKindMock(cond: Json): string | null {
  const kind = String(cond?.kind ?? '');
  if (kind === 'AND' || kind === 'OR') {
    for (const child of (Array.isArray(cond?.children) ? cond.children : [])) {
      const bad = findUnsupportedEdgeConditionKindMock(child);
      if (bad) return bad;
    }
    return null;
  }
  if (['COMPARE', 'RANGE', 'HYSTERESIS', 'SLOPE', 'WINDOW_AGG', 'EXPRESSION'].includes(kind)) {
    return null;
  }
  return kind;
}

function compileEdgeConditionMock(cond: Json): Json {
  const kind = String(cond?.kind ?? '');
  if (kind === 'AND' || kind === 'OR') {
    return {
      kind,
      children: (Array.isArray(cond?.children) ? cond.children : []).map(compileEdgeConditionMock),
    };
  }
  if (kind === 'EXPRESSION') {
    const inputs: Record<string, string> = {};
    for (const [k, reading] of Object.entries((cond?.inputs ?? {}) as Record<string, Json>)) {
      inputs[k] = `${reading.deviceId}/${reading.pointCode}`;
    }
    return { kind: 'EXPRESSION', expression: cond.expression, inputs };
  }
  const input = cond?.reading ? `${cond.reading.deviceId}/${cond.reading.pointCode}` : undefined;
  if (kind === 'COMPARE') {
    const v = cond.value;
    const typed = typeof v === 'number'
      ? { type: 'NUMBER', number: v }
      : typeof v === 'boolean'
        ? { type: 'BOOLEAN', boolean: v }
        : { type: 'STRING', string: String(v ?? '') };
    return { kind: 'COMPARE', input, operator: cond.operator, value: typed };
  }
  if (kind === 'RANGE') {
    return { kind: 'RANGE', input, minimum: cond.minimum, maximum: cond.maximum };
  }
  if (kind === 'HYSTERESIS') {
    return { kind: 'HYSTERESIS', input, direction: cond.direction ?? 'ABOVE', trigger: cond.trigger, reset: cond.reset };
  }
  if (kind === 'SLOPE') {
    return { kind: 'SLOPE', input, operator: cond.operator, delta: cond.delta, windowSeconds: cond.windowSeconds };
  }
  return {
    kind: 'WINDOW_AGG',
    input,
    agg: cond.agg,
    windowType: cond.windowType,
    windowSeconds: cond.windowSeconds,
    minSamples: cond.minSamples ?? 1,
    operator: cond.operator,
    threshold: cond.threshold,
  };
}

function compileSiteRulesEdgeMock(
  siteId: string,
  bundleRevision: number,
  bundleDigest: string,
  rules: readonly Json[],
  now: string,
): { readonly issues: Json[]; readonly result?: Json } {
  const { compiled, graph, issues } = compileRuleHopDepths(rules);
  if (issues.length > 0) {
    return { issues };
  }
  const byId = new Map(compiled.map((r) => [String(r.ruleId), r]));
  const compiledEdgeSet = new Set<string>();
  const eligibility: Json[] = [];
  const edgeRules: Json[] = [];

  for (const ruleId of graph.topologicalOrder as string[]) {
    const r = byId.get(ruleId);
    if (!r) continue;
    const target = (r.executionTarget as 'CLOUD' | 'EDGE' | 'CLOUD_AND_EDGE' | undefined) ?? 'CLOUD';
    let compiledOk = true;
    let reasonCode: string | undefined;
    let message: string | undefined;

    if (target === 'CLOUD') {
      compiledOk = false;
      reasonCode = 'CLOUD_ONLY_TARGET';
      message = 'rule executionTarget is CLOUD';
    } else {
      const badRaise = findUnsupportedEdgeConditionKindMock(r.raise);
      const badClear = findUnsupportedEdgeConditionKindMock(r.clear);
      if (badRaise || badClear) {
        compiledOk = false;
        reasonCode = 'EDGE_UNSUPPORTED_CONDITION_KIND';
        message = `condition kind ${badRaise ?? badClear} is not supported on edge runtime`;
      } else if (target === 'EDGE' && Array.isArray(r.actions) && r.actions.some((a: Json) => a.kind !== 'PROTECTION_COMMAND')) {
        compiledOk = false;
        reasonCode = 'EDGE_CLOUD_ONLY_ACTION';
        message = 'EDGE rule cannot declare cloud-only action';
      } else if (
        (r.dependencyGate === 'ALL_ACTIVE' || r.dependencyGate === 'ANY_ACTIVE')
        && Array.isArray(r.dependsOnRuleIds)
        && r.dependsOnRuleIds.some((dep: string) => !compiledEdgeSet.has(dep))
      ) {
        compiledOk = false;
        reasonCode = 'EDGE_UPSTREAM_NOT_ON_EDGE';
        message = 'upstream rule does not compile to edge';
      } else if (edgeRules.length >= 128) {
        compiledOk = false;
        reasonCode = 'EDGE_BUNDLE_LIMIT_EXCEEDED';
        message = 'edge rule bundle supports at most 128 rules';
      }
    }

    eligibility.push({
      ruleId,
      title: r.title,
      executionTarget: target,
      compiled: compiledOk,
      ...(reasonCode ? { reasonCode, message } : {}),
    });
    if (!compiledOk) continue;
    compiledEdgeSet.add(ruleId);
    const edgeDeps = (r.dependencyGate === 'ALL_ACTIVE' || r.dependencyGate === 'ANY_ACTIVE') && Array.isArray(r.dependsOnRuleIds)
      ? [...r.dependsOnRuleIds.filter((dep: string) => compiledEdgeSet.has(dep))].sort()
      : [];
    const protActions = (Array.isArray(r.actions) ? r.actions : [])
      .filter((a: Json) => a.kind === 'PROTECTION_COMMAND')
      .map((a: Json) => ({
        kind: 'PROTECTION_COMMAND',
        ...(a.triggerOn ? { triggerOn: a.triggerOn } : {}),
        targetDeviceId: a.targetDeviceId,
        ...(a.targetPointCode ? { targetPointCode: a.targetPointCode } : {}),
        capability: a.capability,
        ...(a.parameters ? { parameters: a.parameters } : {}),
      }));
    edgeRules.push({
      ruleId,
      ...(r.alarmType ? { alarmType: r.alarmType } : {}),
      title: r.title,
      severity: r.severity,
      executionTarget: target,
      ...(edgeDeps.length > 0 ? { dependsOnRuleIds: edgeDeps, dependencyGate: r.dependencyGate } : {}),
      qualityPolicy: r.qualityPolicy ?? 'VALID_ONLY',
      freshnessSeconds: r.freshnessSeconds ?? 900,
      triggerMode: r.triggerMode,
      ...(r.triggerMode === 'DURATION' ? { durationSeconds: r.durationSeconds ?? 1 } : {}),
      ...(r.triggerMode === 'REPEATING' ? { repeatCount: r.repeatCount ?? 1 } : {}),
      raise: compileEdgeConditionMock(r.raise),
      clear: compileEdgeConditionMock(r.clear),
      ...(protActions.length > 0 ? { actions: protActions } : {}),
    });
  }

  const digestRules = [...edgeRules]
    .map((rule): Json => ({
      ...rule,
      ...(Array.isArray(rule.dependsOnRuleIds) ? { dependsOnRuleIds: [...rule.dependsOnRuleIds].sort() } : {}),
    }))
    .sort((a, b) => (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0));
  const digestInput = { schemaVersion: 1, siteId, bundleRevision, ...(bundleDigest ? { bundleDigest } : {}), rules: digestRules };
  const edgeBundleDigest = createHash('sha256').update(JSON.stringify(digestInput)).digest('hex');
  const bundle: Json = {
    schemaVersion: 1,
    siteId,
    bundleRevision,
    ...(bundleDigest ? { bundleDigest } : {}),
    edgeBundleDigest,
    compiledAt: now,
    rules: edgeRules,
  };
  return {
    issues: [],
    result: {
      siteId,
      bundleRevision,
      ...(bundleDigest ? { bundleDigest } : {}),
      edgeBundleDigest,
      compiledAt: now,
      edgeRuleCount: edgeRules.length,
      cloudOnlyCount: rules.length - edgeRules.length,
      eligibility,
      bundle,
    },
  };
}

function compileRuleHopDepths(rules: readonly Json[]): {
  readonly compiled: Json[];
  readonly graph: Json;
  readonly issues: Json[];
} {
  const byId = new Map(rules.map((r) => [String(r.ruleId), r]));
  const depthMemo = new Map<string, number>();
  const visiting = new Set<string>();
  const cycleIds = new Set<string>();
  const depthOf = (id: string): number => {
    if (depthMemo.has(id)) return depthMemo.get(id)!;
    if (visiting.has(id)) {
      cycleIds.add(id);
      return 0;
    }
    visiting.add(id);
    const rule = byId.get(id);
    const deps: string[] = Array.isArray(rule?.dependsOnRuleIds) ? rule.dependsOnRuleIds : [];
    let maxDep = -1;
    for (const dep of deps) {
      if (byId.has(dep)) maxDep = Math.max(maxDep, depthOf(dep));
    }
    visiting.delete(id);
    const depth = maxDep >= 0 ? maxDep + 1 : 0;
    depthMemo.set(id, depth);
    return depth;
  };
  const issues: Json[] = [];
  for (const r of rules) {
    const id = String(r.ruleId);
    const deps: string[] = Array.isArray(r.dependsOnRuleIds) ? r.dependsOnRuleIds : [];
    const gate = typeof r.dependencyGate === 'string' ? r.dependencyGate : '';
    if (deps.length === 0 && (gate === 'ALL_ACTIVE' || gate === 'ANY_ACTIVE')) {
      issues.push({ ruleId: id, field: 'dependencyGate', code: 'INVALID_DEPENDENCY_GATE', message: 'dependencyGate requires non-empty dependsOnRuleIds' });
    }
    for (const dep of deps) {
      if (dep === id || !byId.has(dep)) {
        issues.push({ ruleId: id, field: 'dependsOnRuleIds', code: 'UNKNOWN_DEPENDENCY', message: `unknown dependency ${dep}` });
      }
    }
    const rawDepth = depthOf(id);
    if (rawDepth > 3) {
      issues.push({ ruleId: id, field: 'dependsOnRuleIds', code: 'MAX_LINKAGE_HOPS_EXCEEDED', message: `hopDepth ${rawDepth} exceeds maximum 3` });
    }
  }
  if (cycleIds.size > 0) {
    issues.push({ code: 'RULE_CYCLE_DETECTED', message: '检测到规则依赖环路' });
  }
  const compiled: Json[] = rules.map((r): Json => {
    const hopDepth = Math.min(3, depthMemo.get(String(r.ruleId)) ?? 0);
    return { ...r, hopDepth };
  });
  let maxHopDepth = 0;
  const edges: Json[] = [];
  const nodes = compiled.map((r) => {
    const hopDepth = Number(r.hopDepth ?? 0);
    if (hopDepth > maxHopDepth) maxHopDepth = hopDepth;
    const deps: string[] = Array.isArray(r.dependsOnRuleIds) ? r.dependsOnRuleIds : [];
    for (const dep of deps) edges.push({ fromRuleId: dep, toRuleId: r.ruleId });
    return {
      ruleId: r.ruleId,
      title: r.title,
      severity: r.severity,
      ...(r.ruleKind ? { ruleKind: r.ruleKind } : {}),
      executionTarget: r.executionTarget ?? 'CLOUD',
      hopDepth,
      dependsOnRuleIds: deps,
      actionCount: Array.isArray(r.actions) ? r.actions.length : 0,
    };
  });
  return {
    compiled,
    graph: {
      nodes,
      edges,
      topologicalOrder: compiled.map((r) => r.ruleId),
      maxHopDepth,
    },
    issues,
  };
}

export class Gateway {
  principalOverride: Json | null = null;
  readonly tenantPrincipals = new Map<string, Json>();
  readonly tenantSites = new Map<string, Json[]>();
  readonly tenantSwitchRequests: string[] = [];
  readonly gatewayWaveformRules = new Map<string, Json[]>();
  readonly gatewayWaveformCaptures = new Map<string, Json[]>();
  readonly gatewayHostMetricsState = new Map<string, Json>();
  assetModel: Json = fixture<Json>('asset-model.json');
  readonly alarms = fixture<Json[]>('alarms.json');
  readonly alarmEvaluations: Record<string, Json[]> = {};
  // The Site's rules in effect, with immutable revision ledger for workbench publish/rollback tests.
  alarmRules: Json[] = structuredClone(INITIAL_ALARM_RULES);
  alarmRuleBundleRevision = 1;
  alarmRuleBundleDigest = digestAlarmRules(INITIAL_ALARM_RULES);
  readonly alarmRuleRevisionSnapshots = new Map<number, Json[]>([[1, structuredClone(INITIAL_ALARM_RULES)]]);
  readonly alarmRuleRevisions: Json[] = [
    {
      bundleRevision: 1,
      bundleDigest: digestAlarmRules(INITIAL_ALARM_RULES),
      changeNote: '初始规则文件同步基线',
      source: 'CLI_SYNC',
      summary: {
        added: INITIAL_ALARM_RULES.length,
        changed: 0,
        unchanged: 0,
        retired: 0,
        addedRuleIds: INITIAL_ALARM_RULES.map((r) => r.ruleId),
        changedRuleIds: [],
        unchangedRuleIds: [],
        retiredRuleIds: [],
      },
      ruleCount: INITIAL_ALARM_RULES.length,
      publishedAt: '2026-10-01T00:00:00.000Z',
      publishedBy: principal.principalId,
      publishedByName: principal.principal.displayName,
    },
  ];
  alarmRuleTemplateSeq = 10;
  alarmRuleTemplates: Json[] = [
    {
      templateId: '01930000-0000-7000-8000-000000000001',
      templateKey: 'chiller-slope-rise',
      displayName: '冷机供水温度骤升基准模板',
      description: '监测冷机供水温度短时快速温升，默认平台评估并按站点覆写保留温升幅度。',
      deviceType: 'CHILLER',
      thingModelCode: 'chiller.standard',
      alarmType: 'rule_slope/chiller_supply_rise',
      ruleKind: 'SLOPE',
      defaultSeverity: 'WARNING',
      defaultExecutionTarget: 'CLOUD',
      boundSiteIds: [SITE_ID],
      latestVersion: 1,
      latestSpec: {
        title: '冷机供水温度骤升',
        summary: '供水温度 5 分钟内骤升触发预警。',
        alarmType: 'rule_slope/chiller_supply_rise',
        severity: 'WARNING',
        ruleKind: 'SLOPE',
        executionTarget: 'CLOUD',
        triggerMode: 'SIMPLE',
        raise: {
          kind: 'SLOPE',
          pointCode: 'supply_water_temperature',
          operator: 'GTE',
          delta: 3,
          windowSeconds: 300,
        },
        clear: {
          kind: 'COMPARE',
          pointCode: 'supply_water_temperature',
          operator: 'LTE',
          value: 12.0,
        },
      },
      status: 'ACTIVE',
      createdBy: MY_ID,
      updatedBy: MY_ID,
      createdAt: '2026-10-01T08:00:00Z',
      updatedAt: '2026-10-01T08:00:00Z',
    },
  ];
  alarmRuleTemplateReleases: Record<string, Json[]> = {
    '01930000-0000-7000-8000-000000000001': [
      {
        releaseId: '01930000-0000-7000-8000-000000000101',
        templateId: '01930000-0000-7000-8000-000000000001',
        version: 1,
        ruleSpec: {
          title: '冷机供水温度骤升',
          summary: '供水温度 5 分钟内骤升触发预警。',
          alarmType: 'rule_slope/chiller_supply_rise',
          severity: 'WARNING',
          ruleKind: 'SLOPE',
          executionTarget: 'CLOUD',
          triggerMode: 'SIMPLE',
          raise: {
            kind: 'SLOPE',
            pointCode: 'supply_water_temperature',
            operator: 'GTE',
            delta: 3,
            windowSeconds: 300,
          },
          clear: {
            kind: 'COMPARE',
            pointCode: 'supply_water_temperature',
            operator: 'LTE',
            value: 12.0,
          },
        },
        changeNote: '初始标准冷机供温骤升模板',
        publishedBy: MY_ID,
        publishedByName: principal.displayName ?? '值班工程师',
        publishedAt: '2026-10-01T08:00:00Z',
      },
    ],
  };
  readonly workOrders = fixture<Json[]>('work-orders.json');
  readonly snapshots = fixture<Json>('snapshots.json');
  readonly commands: Json[] = [];
  readonly priorityLockedDeviceIds = new Set<string>();
  /** The Site's control mode and asset locks, as the Registry owner keeps them. */
  controlState: Json = {
    tenantId: principal.context.tenantId, siteId: SITE_ID, controlMode: 'REMOTE_AUTO', reason: '', updatedBy: null, updatedByName: null, updatedAt: null, revision: 1, assetLocks: [], devicePriorityLocks: [],
  };
  readonly replayedControlAlarmDlqIds = new Set<string>();
  readonly replayedRuleDlqIds = new Set<string>();
  readonly replayedEdgeAlarmEventIds = new Set<string>();
  /** Seeds a completed offline edge alarm trigger + clear replay idempotently by eventId. */
  ingestEdgeOfflineAlarmReplay(eventId = 'edge-rule:01910000-b000-7000-8000-00000000000f:2'): {
    readonly alarmId: string;
    readonly duplicated: boolean;
  } {
    const alarmId = '01990000-a950-7000-8000-000000000001';
    if (this.replayedEdgeAlarmEventIds.has(eventId)) {
      return { alarmId, duplicated: true };
    }
    this.replayedEdgeAlarmEventIds.add(eventId);
    const gatewayId = '018f3e00-4000-7000-8000-000000000100';
    const chillerId = '018f3e00-4000-7000-8000-000000000001';
    const ruleId = '01910000-b000-7000-8000-00000000000f';
    const eventUuid = '01990000-e950-7000-8000-000000000001';
    const correlationId = '01990000-c950-7000-8000-000000000001';
    const digest = 'a1b2c3d4'.repeat(8);
    const occurredAt = '2026-10-02T01:10:00.000Z';
    const clearedAt = '2026-10-02T01:18:00.000Z';
    const receivedAt = '2026-10-02T01:25:00.000Z';
    this.alarms.push({
      schemaVersion: 2,
      alarmId,
      tenantId: principal.context.tenantId,
      siteId: SITE_ID,
      deviceId: chillerId,
      eventId: eventUuid,
      alarmType: 'CHILLER_HIGH_SUPPLY_TEMP_EDGE',
      fingerprint: 'e'.repeat(64),
      incidentCorrelationId: correlationId,
      sourceType: 'SITE_RULE',
      sourceReference: 'edge-rule:chiller-01-high-supply-temp',
      ruleRevision: `${ruleId}#3`,
      title: '冷机供水温度越限（边缘保护触发）',
      summary: '网关离网期间判定冷机供水温度偏高并联动停机保护，重连后已自动补传触发与恢复记录。',
      condition: 'CLEARED',
      currentSeverity: 'CRITICAL',
      peakSeverity: 'CRITICAL',
      occurrenceCount: 1,
      firstOccurredAt: occurredAt,
      lastOccurredAt: occurredAt,
      clearedAt,
      edgeProjection: {
        gatewayId,
        offline: true,
        bundleRevision: 3,
        edgeBundleDigest: digest,
        occurredAt,
        receivedAt,
        triggeredActions: [`STOP:${chillerId}@modbus:unit1:coil:0`],
        clearOffline: true,
        clearOccurredAt: clearedAt,
      },
      evidence: [{ kind: 'edge-rule-event', reference: eventId, capturedAt: occurredAt }],
      links: [
        { kind: 'DEVICE', targetId: chillerId },
        { kind: 'EVENT', targetId: eventUuid },
      ],
      timeline: [
        {
          operation: 'PUBLISH',
          condition: 'ACTIVE',
          reason: 'ALARM_PUBLISHED',
          actorType: 'WORKLOAD',
          actorId: `edge-gateway:${gatewayId}`,
          currentSeverity: 'CRITICAL',
          policyRevision: `${ruleId}#3`,
          correlationId,
          occurredAt,
          version: 1,
        },
        {
          operation: 'CLEAR',
          condition: 'CLEARED',
          reason: 'CLEAR_PREDICATE_MATCHED',
          actorType: 'WORKLOAD',
          actorId: `edge-gateway:${gatewayId}`,
          currentSeverity: 'CRITICAL',
          policyRevision: `${ruleId}#3`,
          correlationId: 'edge-rule:01910000-b000-7000-8000-00000000000f:3',
          occurredAt: clearedAt,
          version: 2,
        },
      ],
      version: 2,
      createdAt: occurredAt,
      updatedAt: clearedAt,
    });
    this.alarmEvaluations[alarmId] = [
      {
        evaluatedAt: clearedAt,
        policyRevisionId: ruleId,
        assignmentId: ruleId,
        inputRevision: 'edge-event:clear:3',
        status: 'NOT_MATCHED',
        effect: 'CLEAR',
        snapshot: {
          asOf: clearedAt,
          siteId: SITE_ID,
          tenantId: principal.context.tenantId,
          subjectType: 'DEVICE',
          subjectId: chillerId,
          eventId: eventUuid,
          correlationId: 'edge-rule:01910000-b000-7000-8000-00000000000f:3',
          inputRevision: 'edge-event:clear:3',
          inputs: {},
          edgeProvenance: {
            gatewayId,
            edgeEventId: 'edge-rule:01910000-b000-7000-8000-00000000000f:3',
            eventType: 'EDGE_RULE_ALARM_CLEARED',
            occurredAt: clearedAt,
            offline: true,
            bundleRevision: 3,
            edgeBundleDigest: digest,
          },
        },
      },
      {
        evaluatedAt: occurredAt,
        policyRevisionId: ruleId,
        assignmentId: ruleId,
        inputRevision: `edge-event:${eventId}`,
        status: 'MATCHED',
        effect: 'PUBLISH',
        snapshot: {
          asOf: occurredAt,
          siteId: SITE_ID,
          tenantId: principal.context.tenantId,
          subjectType: 'DEVICE',
          subjectId: chillerId,
          eventId: eventUuid,
          correlationId,
          inputRevision: `edge-event:${eventId}`,
          inputs: {},
          edgeProvenance: {
            gatewayId,
            edgeEventId: eventId,
            eventType: 'EDGE_RULE_ALARM_RAISED',
            occurredAt,
            offline: true,
            bundleRevision: 3,
            edgeBundleDigest: digest,
          },
        },
        activeIncidentCorrelationId: correlationId,
      },
    ];
    return { alarmId, duplicated: false };
  }

  controlAlarmDeadLetters: Json[] = [
    {
      outboxId: '01910000-e100-7000-8000-000000000001',
      commandId: '01910000-c100-7000-8000-000000000001',
      deviceId: '018f3e00-4000-7000-8000-000000000001',
      eventKind: 'OUTCOME_UNKNOWN',
      reasonCode: 'VERIFY_TIMEOUT',
      attempts: 5,
      lastErrorCode: 'CONTROL_ALARM_HTTP_FAILED',
      createdAt: '2026-11-18T08:15:00.000Z',
      updatedAt: '2026-11-18T08:20:00.000Z',
    },
  ];
  alarmRuleDeadLetters: Json[] = [
    {
      outboxId: '01910000-e200-7000-8000-000000000001',
      siteId: SITE_ID,
      alarmId: '01910000-a200-7000-8000-000000000001',
      alarmVersion: 1,
      assignmentId: '01910000-b000-7000-8000-00000000000b',
      actionIndex: 0,
      triggerKind: 'RAISE',
      actionKind: 'WEBHOOK',
      targetRef: 'https://ops-webhook.example.invalid/hvac-alarm',
      attempts: 4,
      lastErrorCode: 'network_error',
      deadLetteredAt: '2026-11-18T09:10:00.000Z',
      createdAt: '2026-11-18T09:00:00.000Z',
    },
  ];
  siteAlarmRouting: Json = {
    siteId: SITE_ID,
    siteName: '中央机房',
    timezone: 'Asia/Shanghai',
    holdMinutes: 3,
    maxAgeHours: 12,
    rateLimitPerHour: 6,
    quietHours: { start: '22:00', end: '07:00', bypassSeverity: 'MAJOR' },
    rootCauseRules: [
      {
        whenActivePrefix: 'reports-interrupted',
        suppressPrefixes: ['readings-not-updated', 'reading-gap/', 'rules-unevaluable'],
      },
    ],
    routes: [
      {
        name: 'major',
        minSeverity: 'MAJOR',
        cooldownMinutes: 10,
        groupWindowSeconds: 60,
        groupMaxItems: 10,
        groupBy: 'severity',
        notifyAck: true,
        notifyRecovery: true,
        steps: [
          { afterMinutes: 0, channels: ['wecom_app', 'smtp'], recipientCount: 2 },
          { afterMinutes: 15, channels: ['wecom_app', 'smtp', 'wecom_bot'], recipientCount: 4 },
        ],
      },
      {
        name: 'warning',
        minSeverity: 'WARNING',
        cooldownMinutes: 30,
        groupWindowSeconds: 60,
        groupMaxItems: 10,
        groupBy: 'severity',
        notifyAck: false,
        notifyRecovery: false,
        steps: [
          { afterMinutes: 0, channels: ['smtp'], recipientCount: 2 },
        ],
      },
    ],
    configDigest: '7a9e4c1b2f3d8a9012bc34de56fa789012bc34de56fa789012bc34de56fa7890',
    loadedAt: '2026-11-18T08:00:00.000Z',
    reloadCount: 0,
  };
  routingChangedOnNextReload = true;
  /** The latest stage-down and idle-auxiliary evaluation; null until the service evaluated the Site. */
  staging: Json | null = null;
  /** The session signed in with two steps in the last 10 minutes, so high-risk approvals go through. */
  stepUpFresh = false;
  /** Optional synthetic step-up refusal reason for testing TOTP failure handling. */
  stepUpFailureReason: 'CODE_INVALID' | 'CODE_REPLAYED' | 'MFA_NOT_CONFIGURED' | 'MFA_LOCKED' | null = null;
  /** When the forecast is replayed as published; tests that pin the page clock set it to that instant. */
  forecastOrigin: string | null = null;
  /** Multiplies every forecast value, for pages pressed with loads far above anything metered. */
  forecastScale = 1;
  /** Optional custom handler for `device-series:aggregate` so tests can simulate outages or specific series. */
  aggregateHandler: ((query: Json) => { status?: number; body: unknown } | undefined) | null = null;
  /** Optional custom handler for `analytics/energy-series` so tests can simulate fully priced daily series. */
  energySeriesHandler: ((query: Json) => { status?: number; body: unknown } | undefined) | null = null;
  readonly findings = replayFindings(fixture<Json>('fdd-findings.json').items, new Date().toISOString());
  /** The Site's latest published recommendation; null until a run publishes one. */
  optimization: Json | null = null;
  /** How the Site's Optimization schedule last fired; null defaults to NOT_SCHEDULED with CALIBRATED + CONFIRMED. */
  optimizationPreparation: Json | null = null;
  /** The Site's automatic optimization control lease state (MANUAL_CONFIRM by default). */
  autoControlLeaseState: Json = {
    tenantId: principal.context.tenantId,
    siteId: SITE_ID,
    confirmationMode: 'MANUAL_CONFIRM',
    activeLease: null,
    latestLease: null,
  };
  /** Recent 30-minute automated optimization execution monitors for the Site. */
  optimizationExecutionMonitors: Json[] = [];
  /** The Chiller COP Model's latest read-only shadow evaluation; null when no SHADOW row exists. */
  optimizationShadow: Json | null = null;
  shadowReads = 0;
  /** 14-day solver routing, normalized COP comparison, and guardrail negative-sample flywheel summary. */
  optimizationGovernanceSummary: Json | null = {
    tenantId: principal.context.tenantId,
    siteId: SITE_ID,
    windowDays: 14,
    generatedAt: '2026-10-11T16:47:21Z',
    activeSolver: {
      servingRef: 'builtin://hvac-recommendation-v1',
      source: 'DEFAULT',
      loopKey: 'chilled_water_supply_temp',
      deploymentRevisionId: null,
    },
    tickCounts: {
      aiClosedLoop: 24,
      aiShadow: 16,
      ruleBaseline: 30,
      manualOverride: 2,
    },
    copComparison: {
      matchedBinCount: 1,
      matchedAiSamples: 18,
      matchedBaselineSamples: 24,
      weightedBaselineCOP: 4.42,
      weightedAiCOP: 4.79,
      weightedCopUpliftPct: 8.3,
      totalEstimatedSavedKWh: 14.8,
      cells: [
        {
          wetBulbMinC: 22.0,
          wetBulbMaxC: 24.0,
          coolingLoadMinKW: 400,
          coolingLoadMaxKW: 600,
          baselineSamples: 24,
          aiSamples: 18,
          baselineCOP: 4.42,
          aiCOP: 4.79,
          copUpliftPct: 8.3,
          estimatedSavedKWh: 14.8,
        },
      ],
    },
    flywheel: {
      totalSamples: 5,
      guardrailClamped: 2,
      guardrailVetoed: 1,
      manualOverride: 1,
      monitorTripped: 1,
      trackingDeviation: 0,
    },
  };
  governanceReads = 0;
  allowedSolverHosts: string[] = ['ai-solver-service:8090'];
  edgeModelsState: {
    artifacts: Json[];
    approvals: Json[];
    deployments: Json[];
    evaluations: Json[];
    driftObservations: Json[];
    rollbacks: Json[];
    desiredBundles: Json[];
  } = {
    artifacts: [
      {
        id: '019a0000-0001-7000-8000-000000000001',
        versionId: '019a0000-0001-7000-8000-000000000101',
        domain: 'EDGE_CONTROL',
        modelKey: 'chiller-cop-opt',
        version: '1.0.0',
        name: '冷机 COP 基准参数集',
        description: '松雅轩一期冷站基准控制参数',
        objectUri: 'edge-bundle://EDGE_CONTROL/chiller-cop-opt/1.0.0',
        checksumSha256: 'a1'.repeat(32),
        maxShadowDeviation: 1.5,
        hyperparams: {
          copCoefficients: [3.8, 0.06, -0.002],
          supplyTempSetpointMinC: 6.5,
          supplyTempSetpointMaxC: 10.5,
          pumpFrequencyMinHz: 28,
          pumpFrequencyMaxHz: 50,
          stageUpLoadPct: 82,
          stageDownLoadPct: 45,
          targetPointCodes: ['CHW_SUPPLY_TEMP_SP'],
        },
        gatewayId: '018f3e00-4000-7000-8000-000000000100',
        signed: true,
        approvalStatus: 'APPROVED',
        latestApprovalReason: '基线验收通过',
        latestEvaluation: 'PASSED',
        createdAt: '2026-11-20T08:00:00.000Z',
      },
    ],
    approvals: [
      {
        id: '019a0000-0002-7000-8000-000000000001',
        artifactId: '019a0000-0001-7000-8000-000000000001',
        versionId: '019a0000-0001-7000-8000-000000000101',
        domain: 'EDGE_CONTROL',
        modelKey: 'chiller-cop-opt',
        version: '1.0.0',
        evaluationId: null,
        decision: 'APPROVED',
        actorType: 'USER',
        actorId: MY_ID,
        reason: '基线验收通过',
        policyRevision: 'edge-mlops-v1',
        decidedAt: '2026-11-20T08:05:00.000Z',
      },
    ],
    deployments: [
      {
        id: '019a0000-0003-7000-8000-000000000001',
        artifactId: '019a0000-0001-7000-8000-000000000001',
        versionId: '019a0000-0001-7000-8000-000000000101',
        domain: 'EDGE_CONTROL',
        modelKey: 'chiller-cop-opt',
        version: '1.0.0',
        approvalId: '019a0000-0002-7000-8000-000000000001',
        environment: 'PRODUCTION',
        status: 'ACTIVE',
        servingRef: 'edge-gateway://018f3e00-4000-7000-8000-000000000100',
        gatewayId: '018f3e00-4000-7000-8000-000000000100',
        revision: 1,
        effectiveFrom: '2026-11-20T08:10:00.000Z',
        effectiveTo: null,
        hyperparams: {
          copCoefficients: [3.8, 0.06, -0.002],
          supplyTempSetpointMinC: 6.5,
          supplyTempSetpointMaxC: 10.5,
          pumpFrequencyMinHz: 28,
          pumpFrequencyMaxHz: 50,
          stageUpLoadPct: 82,
          stageDownLoadPct: 45,
          targetPointCodes: ['CHW_SUPPLY_TEMP_SP'],
        },
      },
    ],
    evaluations: [],
    driftObservations: [
      {
        id: '019a0000-0004-7000-8000-000000000001',
        deploymentId: '019a0000-0003-7000-8000-000000000001',
        metricCode: 'SHADOW_MAX_ABS_DEVIATION',
        observedValue: 0.35,
        threshold: 1.5,
        driftStatus: 'NORMAL',
        evidence: { modelKey: 'chiller-cop-opt', version: '1.0.0', sampleCount: 120, meanAbsDeviation: 0.14 },
        observedAt: '2026-11-22T10:00:00.000Z',
      },
    ],
    rollbacks: [],
    desiredBundles: [],
  };
  optimizationCanaryBindings: Json[] = [
    {
      id: '01990000-2200-7000-8000-000000000001',
      tenantId: principal.context.tenantId,
      siteId: SITE_ID,
      loopKey: 'CHW_PUMP',
      servingRef: 'builtin://chiller-cop-model',
      status: 'ACTIVE',
      createdAt: '2026-10-10T08:00:00Z',
      updatedAt: '2026-10-11T08:00:00Z',
    },
  ];
  optimizationNegativeSamples: Json[] = [
    {
      id: '01990000-3300-7000-8000-000000000001',
      decisionId: '01990000-4400-7000-8000-000000000001',
      recommendationId: '01990000-5500-7000-8000-000000000001',
      monitorId: null,
      traceId: '11111111111111111111111111111111',
      sampleKind: 'GUARDRAIL_CLAMPED',
      reasonCode: 'step_rate_limit',
      solverServingRef: 'http://ai-solver-service:8090',
      rawRecommendedValue: 10.5,
      appliedOrClampedValue: 8.5,
      occurredAt: '2026-10-11T15:30:00Z',
      guardrailTrace: [
        { stage: 'hard_clamp', action: 'pass', before: 10.5, after: 10.5 },
        { stage: 'slew_rate', action: 'clamped', before: 10.5, after: 8.5, reason: 'max step 1C' },
      ],
      featureSnapshot: {
        supplyTempC: 7.5,
        zoneMaxTempC: 24.4,
        outdoorWetBulbC: 23.2,
        coolingLoadKW: 520,
        chillerPowerKW: 112,
        observedCOP: 4.64,
        runningChillers: 2,
        cabinetLocalManual: false,
        deviceFaultActive: false,
        leaseDeadbandC: 0.2,
        supplyTempMinC: 5.5,
        supplyTempMaxC: 12.0,
      },
    },
    {
      id: '01990000-3300-7000-8000-000000000002',
      decisionId: '01990000-4400-7000-8000-000000000002',
      recommendationId: null,
      monitorId: '01990000-6600-7000-8000-000000000002',
      traceId: '22222222222222222222222222222222',
      sampleKind: 'MANUAL_OVERRIDE',
      reasonCode: 'manual_backoff',
      solverServingRef: 'builtin://chiller-cop-model',
      rawRecommendedValue: 8.0,
      appliedOrClampedValue: 7.0,
      occurredAt: '2026-10-11T14:15:00Z',
      guardrailTrace: [
        { stage: 'manual_backoff', action: 'vetoed', before: 8.0, after: 7.0, reason: 'manual backoff window' },
      ],
      featureSnapshot: {
        supplyTempC: 7.0,
        zoneMaxTempC: 24.1,
        outdoorWetBulbC: 22.8,
        coolingLoadKW: 480,
        chillerPowerKW: 105,
        observedCOP: 4.57,
        runningChillers: 2,
        cabinetLocalManual: false,
        deviceFaultActive: false,
        leaseDeadbandC: 0.2,
        supplyTempMinC: 5.5,
        supplyTempMaxC: 12.0,
      },
    },
  ];
  /** IAM refuses Energy Analytics for the Site, as it does for a Site outside the principal's analytics grant. */
  analyticsDenied = false;
  /** IAM refuses Alarm listing for the Site. */
  alarmsDenied = false;
  /** IAM refuses Command listing for the Site. */
  commandsDenied = false;
  /** Recorded Tenant audit records and an IAM refusal override for `/api/v1/audit/search`. */
  readonly auditRecords = fixture<Json[]>('audit-records.json');
  auditDenied = false;
  /** Daily energy series repeat the recorded day's total each day, so days line up with other daily series. */
  energyByDay = false;
  /** Telemetry fails the weather station's daily temperature. */
  outdoorFailing = false;
  /** Machines whose sub-meter the recorded device breakdown leaves out. */
  unmeteredDeviceIds: readonly string[] = [];
  /** Critical reading-gap items returned by `GET /api/v1/sites/{siteId}/data-gaps` (#799). */
  dataGaps: Json[] = [];
  /** report-service's kept snapshots of closed months; a month without one answers 404. */
  reportSnapshots: Json[] = [];
  /** The Site's import Tariff in effect; null when none is assigned. */
  tariff: Json | null = fixture<Json>('tariff.json');
  /** What the next requested run publishes; null while the owner declines it for missing inputs. */
  nextRecommendation: Json | null = null;
  /** The low-delta-T rule revision FDD holds for the Tenant, as the seed publishes it; null while it cannot be read. */
  fddRule: { revisionId: string; revision: number; minimumDeltaTC: number; windowMinutes: number; operatingGates: Json; effectiveFrom: string } | null = {
    revisionId: '01910000-0000-7000-8000-860000000001', revision: 1, minimumDeltaTC: 3.5, windowMinutes: 15,
    operatingGates: {
      minimumOperatingShare: 0.7, minimumLowShare: 0.7, temperatureHoldMinutes: 2, gateHoldMinutes: 10,
      chillerRunning: { minimumRatedPowerFraction: 0.1 }, loadRatio: { minimum: 0.15 }, chilledWaterPumpRunning: {},
    },
    effectiveFrom: '2026-01-01T00:00:00Z',
  };
  /** Minutes of the rule's window the plant operated; under the rule's share FDD does not judge it. */
  fddOperatingMinutes: number | null = null;
  /** The Site's energy conservation measures as the M&V owner keeps them, newest first. */
  readonly measures: Json[] = [];
  /** Optional fitted baseline override used when tests exercise implement/refit with bivariate models. */
  savingsBaselineOverride: Json | null = null;
  /** The Site's weekly Operating Schedule and Operating Exceptions as the Registry owner keeps them. */
  operatingSchedule: Json = {
    id: null,
    tenantId: principal.context.tenantId,
    siteId: SITE_ID,
    timezone: 'Asia/Shanghai',
    name: '标准供冷周计划',
    preCoolLeadMinutes: 45,
    coastDownLagMinutes: 30,
    revision: 0,
    updatedBy: null,
    updatedAt: null,
    slots: [],
  };
  readonly operatingExceptions: Json[] = [];
  /** The Site's Monthly Electricity Budgets and Utility Bills as the Registry owner keeps them. */
  readonly electricityBudgets: Json[] = [];
  readonly utilityBills: Json[] = [];
  /** Manual accounting recalculation jobs queued for the Site. */
  readonly accountingRecalcJobs: Json[] = [];
  /** Site demand control policy (disabled by default at revision 0, matching the Registry owner). */
  demandPolicy: Json = {
    tenantId: principal.context.tenantId,
    siteId: SITE_ID,
    enabled: false,
    billingMode: 'NONE',
    monthlyDemandRatePerKW: 0,
    contractDemandKW: null,
    targetDemandKW: 0,
    warningShare: 0.9,
    staggerStartIntervalMinutes: 15,
    note: '',
    revision: 0,
    updatedBy: null,
    updatedByDisplay: '',
    createdAt: null,
    updatedAt: null,
  };
  /** Latest demand-shaving evaluation snapshot (null returns 404). */
  demandShavingEvaluation: Json | null = null;
  /** Verified monthly demand-charge savings rows returned by M&V. */
  demandMonths: Json[] = [];
  /** Site-level calendar overrides for TOU holiday/special workday resolution. */
  accountingHolidays: Json[] = [
    {
      id: '01990000-1300-7000-8000-000000000001',
      tenantId: principal.context.tenantId,
      siteId: SITE_ID,
      holidayDate: '2026-10-01',
      dayType: 'HOLIDAY',
      label: '国庆节',
      revision: 1,
      createdAt: '2026-09-20T00:00:00.000Z',
      updatedAt: '2026-09-20T00:00:00.000Z',
    },
    {
      id: '01990000-1300-7000-8000-000000000002',
      tenantId: principal.context.tenantId,
      siteId: SITE_ID,
      holidayDate: '2026-10-10',
      dayType: 'SPECIAL_DAY',
      label: '节前调休工作日',
      revision: 1,
      createdAt: '2026-09-20T00:00:00.000Z',
      updatedAt: '2026-09-20T00:00:00.000Z',
    },
  ];
  /** Versioned CT/PT transformer ratios and multipliers per site meter/point. */
  meterRatioVersions: Json[] = [
    {
      id: '01990000-1350-7000-8000-000000000001',
      tenantId: principal.context.tenantId,
      siteId: SITE_ID,
      meterBindingId: null,
      pointId: '01910000-0000-7000-8000-000000000034',
      ctRatio: 40,
      ptRatio: 1,
      meterMultiplier: 1,
      cloudMultiplier: 40,
      ratioApplicationMode: 'PLATFORM_APPLIED',
      readingUnit: 'kWh',
      effectiveFrom: '2026-06-01T00:00:00.000Z',
      effectiveTo: null,
      status: 'RELEASED',
      revision: 1,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    },
    {
      id: '01990000-1350-7000-8000-000000000002',
      tenantId: principal.context.tenantId,
      siteId: SITE_ID,
      meterBindingId: null,
      pointId: '01910000-0000-7000-8000-000000000034',
      ctRatio: 20,
      ptRatio: 1,
      meterMultiplier: 1,
      cloudMultiplier: 20,
      ratioApplicationMode: 'PLATFORM_APPLIED',
      readingUnit: 'kWh',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      effectiveTo: '2026-06-01T00:00:00.000Z',
      status: 'RELEASED',
      revision: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  /** Counter cleaning & anomaly audit samples for the Site. */
  counterAuditSamples: Json[] = [
    {
      pointId: '01910000-0000-7000-8000-000000000034',
      deviceId: '018f3e00-4000-7000-8000-000000000005',
      telemetryKey: 'energy',
      periodStart: '2026-10-10T06:30:00.000Z',
      periodEnd: '2026-10-10T06:40:00.000Z',
      rawPrevious: 14280.5,
      rawCurrent: 0,
      cleanedDeltaKWh: null,
      transitionType: 'INVALID_ZERO_DROP',
      quality: 'INVALID',
      qualityReasons: ['COUNTER_ZERO_DROP'],
      unit: 'kWh',
    },
    {
      pointId: '01910000-0000-7000-8000-000000000034',
      deviceId: '018f3e00-4000-7000-8000-000000000005',
      telemetryKey: 'energy',
      periodStart: '2026-10-10T05:20:00.000Z',
      periodEnd: '2026-10-10T05:30:00.000Z',
      rawPrevious: 14280.5,
      rawCurrent: 999999,
      cleanedDeltaKWh: null,
      transitionType: 'INVALID_SPIKE',
      quality: 'INVALID',
      qualityReasons: ['COUNTER_STEP_SPIKE'],
      unit: 'kWh',
    },
    {
      pointId: '01910000-0000-7000-8000-000000000034',
      deviceId: '018f3e00-4000-7000-8000-000000000005',
      telemetryKey: 'energy',
      periodStart: '2026-10-10T04:10:00.000Z',
      periodEnd: '2026-10-10T04:20:00.000Z',
      rawPrevious: 15020.0,
      rawCurrent: 12.4,
      cleanedDeltaKWh: 12.4,
      transitionType: 'RESET',
      quality: 'GOOD',
      qualityReasons: ['COUNTER_RESET'],
      unit: 'kWh',
    },
    {
      pointId: '01910000-0000-7000-8000-000000000034',
      deviceId: '018f3e00-4000-7000-8000-000000000005',
      telemetryKey: 'energy',
      periodStart: '2026-10-10T03:00:00.000Z',
      periodEnd: '2026-10-10T03:10:00.000Z',
      rawPrevious: 99985.0,
      rawCurrent: 10.0,
      cleanedDeltaKWh: 25.0,
      transitionType: 'ROLLOVER',
      quality: 'GOOD',
      qualityReasons: ['COUNTER_ROLLOVER'],
      unit: 'kWh',
    },
    {
      pointId: '01910000-0000-7000-8000-000000000034',
      deviceId: '018f3e00-4000-7000-8000-000000000005',
      telemetryKey: 'energy',
      periodStart: '2026-10-10T02:05:00.000Z',
      periodEnd: '2026-10-10T02:15:00.000Z',
      rawPrevious: 15000.0,
      rawCurrent: 15020.0,
      cleanedDeltaKWh: 20.0,
      transitionType: 'INCREASE',
      quality: 'GOOD',
      qualityReasons: [],
      unit: 'kWh',
    },
  ];
  counterAuditStrictWindow = false;
  /** Members of the Tenant as IAM and the identity directory keep them (系统管理 → 用户与角色). */
  readonly members: Json[] = [
    {
      principalId: MY_ID, username: 'duty.engineer', displayName: principal.principal.displayName, email: principal.principal.email,
      enabled: true, locked: false, mfaEnabled: true, lastLoginAt: '2026-10-14T01:20:00Z', self: true,
      assignments: [{ bindingId: '018f3e00-2200-7000-8000-000000000001', roleKey: 'admin' }],
    },
    {
      principalId: '018f3e00-2000-7000-8000-000000000002', username: 'zhou.min', displayName: '周敏', email: 'zhou.min@example.invalid',
      enabled: true, locked: false, mfaEnabled: false, self: false,
      assignments: [{ bindingId: '018f3e00-2200-7000-8000-000000000002', roleKey: 'operator', siteId: SITE_ID }],
    },
  ];
  /** The Operations Agent's Agent Sessions for the Site. */
  readonly assistant = new AssistantOwner();
  sites: Json[] = fixture<Json>('sites.json').items;
  readonly offlineGateways = new Set<string>();
  readonly configShadows = new Map<string, Json>();
  readonly extraCrossSiteAssets: Json[] = [];
  readonly extraCrossSiteDevices: Json[] = [];
  readonly deviceGatewayByDeviceId = new Map<string, string>();
  private p1Seq = 100;
  readonly templateRevisions: Json[] = [
    {
      id: '01910000-7100-7000-8000-000000000001',
      tenantId: principal.context.tenantId,
      templateId: '01910000-7000-7000-8000-000000000001',
      templateKey: 'chiller-standard',
      templateKind: 'DEVICE',
      revisionNumber: 1,
      status: 'RELEASED',
      payload: {
        deviceType: 'CHILLER',
        standardPoints: [
          {
            pointCode: 'chw_supply_temp',
            sourceKey: 'chw_supply_temp',
            displayName: '冷冻水供水温度',
            pointType: 'TELEMETRY',
            valueType: 'NUMBER',
            unit: 'degC',
            writable: false,
            sampleIntervalMs: 5000,
            publishIntervalMs: 5000,
            staleAfterMs: 15000,
          },
        ],
      },
      releaseReferences: { registrySchema: 'v1' },
      releasedAt: '2026-10-01T00:00:00.000Z',
    },
  ];
  readonly templateAssignments: Json[] = [];
  readonly assignedTemplateKeyByTargetId = new Map<string, { templateKey: string; templateRevisionId: string }>();
  readonly concentratorStates = new Map<string, Json>();
  readonly gatewayCredentialsState = new Map<string, { revoked: boolean; enrollmentSeq: number; certSeq: number; records: Json[] }>();
  readonly gatewayQuarantineState = new Map<string, Json[]>();
  readonly gatewayPacketCaptureState = new Map<string, Json>();
  readonly otaPackagesState: Json[] = [
    {
      id: '01995000-0000-7000-8000-000000000001',
      tenantId: principal.context.tenantId,
      component: 'EDGE_GATEWAY',
      version: '1.4.0',
      targetOs: 'linux',
      targetArch: 'armv7l',
      hardwareModels: ['EG8200'],
      minCompatibleVersion: '1.2.0',
      fileName: 'edge-gateway-1.4.0-linux-armv7l.tar.gz',
      fileSizeBytes: 4_521_984,
      sha256: '11'.repeat(32),
      signatureAlg: 'ED25519',
      signingKeyId: 'platform-ota-key-1',
      signatureB64: 'cGxhdGZvcm0tb3RhLXNpZ25hdHVyZS0x',
      releaseNotes: '支持离线目标配置断网自治策略与 A/B OTA 槽位切换。',
      status: 'ACTIVE',
      uploadedBy: MY_ID,
      createdAt: '2026-11-20T08:00:00.000Z',
      updatedAt: '2026-11-20T08:00:00.000Z',
    },
  ];
  readonly otaCampaignsState: Json[] = [
    {
      id: '01995100-0000-7000-8000-000000000001',
      tenantId: principal.context.tenantId,
      name: '1.4.0 稳定基线发布（失败自动暂停示例）',
      packageId: '01995000-0000-7000-8000-000000000001',
      packageVersion: '1.4.0',
      component: 'EDGE_GATEWAY',
      targetOs: 'linux',
      targetArch: 'armv7l',
      targetSiteIds: [SITE_ID],
      targetTags: { env: 'pilot' },
      canaryPercent: 50,
      failureRateThresholdPct: 20,
      healthCheckTimeoutSec: 180,
      autoPromoteRollout: true,
      status: 'PAUSED',
      pauseReason: 'FAILURE_RATE_THRESHOLD_EXCEEDED',
      reason: '试点站 1.4.0 稳定版推送',
      totalCount: 2,
      pendingCount: 1,
      inProgressCount: 0,
      succeededCount: 0,
      failedCount: 1,
      rolledBackCount: 0,
      cancelledCount: 0,
      failureRatePct: 50,
      createdBy: MY_ID,
      updatedBy: MY_ID,
      createdAt: '2026-11-21T02:00:00.000Z',
      updatedAt: '2026-11-21T02:05:00.000Z',
      completedAt: null,
      package: null,
      tasks: [
        {
          id: '01995200-0000-7000-8000-000000000001',
          tenantId: principal.context.tenantId,
          campaignId: '01995100-0000-7000-8000-000000000001',
          packageId: '01995000-0000-7000-8000-000000000001',
          gatewayId: '018f3e00-4000-7000-8000-000000000100',
          siteId: SITE_ID,
          gatewayCode: 'eg8200-commercial-001',
          gatewayName: 'EG8200-COMMERCIAL-001',
          gatewayOnline: true,
          wave: 'CANARY',
          desiredAction: 'APPLY',
          stage: 'FAILED',
          progressPct: 80,
          currentVersion: '1.3.2',
          targetVersion: '1.4.0',
          errorCode: 'HEALTH_CHECK_TIMEOUT',
          errorMessage: '新槽位健康检查超时，已自动回切 1.3.2',
          dispatchedAt: '2026-11-21T02:00:10.000Z',
          lastReportedAt: '2026-11-21T02:04:50.000Z',
          finishedAt: '2026-11-21T02:04:55.000Z',
          createdAt: '2026-11-21T02:00:00.000Z',
          updatedAt: '2026-11-21T02:04:55.000Z',
        },
        {
          id: '01995200-0000-7000-8000-000000000002',
          tenantId: principal.context.tenantId,
          campaignId: '01995100-0000-7000-8000-000000000001',
          packageId: '01995000-0000-7000-8000-000000000001',
          gatewayId: '018f3e00-4000-7000-8000-000000000101',
          siteId: SITE_ID,
          gatewayCode: 'eg8200-commercial-002',
          gatewayName: 'EG8200-COMMERCIAL-002-备用机房长名称网关节点',
          gatewayOnline: false,
          wave: 'ROLLOUT',
          desiredAction: 'APPLY',
          stage: 'PENDING',
          progressPct: 0,
          currentVersion: '1.3.2',
          targetVersion: '1.4.0',
          errorCode: null,
          errorMessage: null,
          dispatchedAt: null,
          lastReportedAt: null,
          finishedAt: null,
          createdAt: '2026-11-21T02:00:00.000Z',
          updatedAt: '2026-11-21T02:00:00.000Z',
        },
      ],
    },
  ];
  otaPackageSeq = 2;
  otaCampaignSeq = 2;
  otaTaskSeq = 10;
  readonly writes: RecordedRequest[] = [];
  readonly unexpected: string[] = [];

  async install(page: Page) {
    await page.route('**/api/v1/**', (route) => this.handle(route));
  }

  private async handle(route: Route) {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const csrfToken = request.headers()['x-csrf-token'];
    const parsedBody = requestPayloadOf(request);
    if (method !== 'GET') this.writes.push({ method, path, body: parsedBody?.recorded ?? parsedBody, csrfToken });
    const agent = this.assistant.respond(SITE_ID, method, path, parsedBody);
    if (agent?.stream !== undefined) return route.fulfill({ status: 200, contentType: 'text/event-stream; charset=utf-8', body: agent.stream });
    const reply = agent ?? this.respond(method, path, url.searchParams, parsedBody, csrfToken);
    if (!reply) {
      this.unexpected.push(`${method} ${path}`);
      return route.fulfill({ status: 404, contentType: 'application/problem+json', body: JSON.stringify({ status: 404, code: 'ROUTE_NOT_FOUND', title: 'Not found' }) });
    }
    if (reply.status === 204) return route.fulfill({ status: 204 });
    return route.fulfill({ status: reply.status ?? 200, contentType: 'application/json', body: JSON.stringify(reply.body) });
  }

  private nextTemplateUuid(prefix = '01930000-0000-7000-8000-'): string {
    this.alarmRuleTemplateSeq += 1;
    return `${prefix}${String(this.alarmRuleTemplateSeq).padStart(12, '0')}`;
  }

  private authorizeAlarmTemplateWrite(path: string, csrfToken: string | undefined): { status: number; body: Json } | null {
    const activePrincipal = this.principalOverride ?? principal;
    const expectedCsrf = activePrincipal.session?.csrfToken ?? principal.session.csrfToken;
    if (!csrfToken || csrfToken !== expectedCsrf) {
      return { status: 403, body: { type: 'about:blank', title: 'Forbidden', status: 403, detail: 'CSRF token required.', instance: path, code: 'CSRF_INVALID', traceId: '0'.repeat(32), retryable: false } };
    }
    const caps: readonly string[] = activePrincipal.authorization?.capabilities ?? [];
    if (!caps.includes('schedule.manage')) {
      return { status: 403, body: { type: 'about:blank', title: 'Forbidden', status: 403, detail: 'Missing schedule.manage capability.', instance: path, code: 'FORBIDDEN', traceId: '0'.repeat(32), retryable: false } };
    }
    return null;
  }

  private formatConditionValue(cond: Json | undefined): string {
    if (!cond) return '—';
    if (cond.kind === 'SLOPE') {
      return `${cond.delta ?? 0} °C / ${Math.round((cond.windowSeconds ?? 300) / 60)} 分钟`;
    }
    if (cond.kind === 'COMPARE') {
      return `${cond.pointCode ?? cond.reading?.pointCode ?? ''} ${cond.operator ?? ''} ${cond.value ?? ''}`.trim();
    }
    return JSON.stringify(cond);
  }

  private templateSpecEqualsRuleRaise(ruleRaise: Json | undefined, tmplRaise: Json | undefined): boolean {
    if (!ruleRaise || !tmplRaise) return false;
    if (ruleRaise.kind === 'SLOPE' && tmplRaise.kind === 'SLOPE') {
      return Number(ruleRaise.delta) === Number(tmplRaise.delta)
        && Number(ruleRaise.windowSeconds ?? 300) === Number(tmplRaise.windowSeconds ?? 300)
        && ruleRaise.operator === tmplRaise.operator;
    }
    if (ruleRaise.kind === 'COMPARE' && tmplRaise.kind === 'COMPARE') {
      return Number(ruleRaise.value) === Number(tmplRaise.value) && ruleRaise.operator === tmplRaise.operator;
    }
    return JSON.stringify(ruleRaise) === JSON.stringify(tmplRaise);
  }

  private isFieldOverridden(overridden: readonly string[], field: string): boolean {
    return overridden.some((entry) => entry === field || entry.startsWith(`${field}.`));
  }

  private buildTemplateRolloutPreview(tmpl: Json, release: Json, siteIds: string[]): Json {
    const spec = release.ruleSpec;
    const sitesPreview: Json[] = [];
    let totalChangedSites = 0;
    let totalPreservedOverrides = 0;
    let totalConflicts = 0;

    for (const siteId of siteIds) {
      if (siteId !== SITE_ID) {
        sitesPreview.push({
          siteId,
          bundleRevision: 0,
          matchedRuleCount: 0,
          willUpdateCount: 0,
          willCreateCount: 0,
          preservedOverrideCount: 0,
          conflictCount: 0,
          ruleDiffs: [],
          note: '目标站点暂未匹配到该物模型模板派生规则。',
        });
        continue;
      }

      const matched = this.alarmRules.filter((r: Json) => r.templateKey === tmpl.templateKey);
      const ruleDiffs: Json[] = [];
      let willUpdate = 0;
      let preservedSite = 0;
      let conflictSite = 0;

      for (const rule of matched) {
        const overridden: string[] = Array.isArray(rule.overriddenFields) ? rule.overriddenFields : [];
        const changedFields: string[] = [];
        const preservedOverrides: string[] = [];
        const conflicts: Json[] = [];

        if (rule.severity !== spec.severity) {
          if (this.isFieldOverridden(overridden, 'severity')) {
            preservedOverrides.push('severity');
          } else {
            changedFields.push('severity');
          }
        }
        if ((rule.executionTarget ?? 'CLOUD') !== spec.executionTarget) {
          if (this.isFieldOverridden(overridden, 'executionTarget')) {
            preservedOverrides.push('executionTarget');
          } else {
            changedFields.push('executionTarget');
          }
        }
        if (!this.templateSpecEqualsRuleRaise(rule.raise, spec.raise)) {
          if (this.isFieldOverridden(overridden, 'raise')) {
            preservedOverrides.push('raise');
            conflicts.push({
              ruleId: rule.ruleId,
              ruleTitle: rule.title,
              field: 'raise',
              fieldLabel: '触发条件',
              siteValue: this.formatConditionValue(rule.raise),
              templateValue: this.formatConditionValue(spec.raise),
              resolution: 'PRESERVED_SITE_OVERRIDE',
            });
          } else {
            changedFields.push('raise');
          }
        }

        if (changedFields.length > 0) willUpdate += 1;
        preservedSite += preservedOverrides.length;
        conflictSite += conflicts.length;
        ruleDiffs.push({
          ruleId: rule.ruleId,
          ruleTitle: rule.title,
          action: changedFields.length > 0 ? 'UPDATE' : 'UNCHANGED',
          changedFields,
          preservedOverrides,
          conflicts,
        });
      }

      if (willUpdate > 0) totalChangedSites += 1;
      totalPreservedOverrides += preservedSite;
      totalConflicts += conflictSite;
      sitesPreview.push({
        siteId,
        bundleRevision: this.alarmRuleBundleRevision,
        matchedRuleCount: matched.length,
        willUpdateCount: willUpdate,
        willCreateCount: 0,
        preservedOverrideCount: preservedSite,
        conflictCount: conflictSite,
        ruleDiffs,
      });
    }

    return {
      templateId: tmpl.templateId,
      templateKey: tmpl.templateKey,
      displayName: tmpl.displayName,
      templateVersion: release.version,
      sites: sitesPreview,
      totalChangedSites,
      totalPreservedOverrides,
      totalConflicts,
    };
  }

  private applyConditionSpecToRule(existingCond: Json, specCond: Json): Json {
    const reading = existingCond?.reading ?? {
      deviceId: existingCond?.reading?.deviceId ?? '018f3e00-4000-7000-8000-000000000006',
      pointCode: specCond.pointCode ?? existingCond?.pointCode ?? 'supply_water_temperature',
    };
    const next: Json = { ...existingCond, kind: specCond.kind, reading };
    if (specCond.operator !== undefined) next.operator = specCond.operator;
    if (specCond.delta !== undefined) next.delta = specCond.delta;
    if (specCond.windowSeconds !== undefined) next.windowSeconds = specCond.windowSeconds;
    if (specCond.value !== undefined) next.value = specCond.value;
    return next;
  }

  private computeAlarmRulePublishResult(activePrincipal: Json, changedRuleIds: string[], changeNote: string): Json {
    this.alarmRuleBundleRevision += 1;
    const bundleDigest = createHash('sha256').update(JSON.stringify(this.alarmRules)).digest('hex');
    this.alarmRuleBundleDigest = bundleDigest;
    const unchangedRuleIds = this.alarmRules
      .map((r: Json) => r.ruleId)
      .filter((id: string) => !changedRuleIds.includes(id));
    const summary = {
      added: 0,
      changed: changedRuleIds.length,
      unchanged: unchangedRuleIds.length,
      retired: 0,
      addedRuleIds: [],
      changedRuleIds,
      unchangedRuleIds,
      retiredRuleIds: [],
    };
    const nowIso = '2026-11-23T12:15:00Z';
    const by = activePrincipal.principalId ?? MY_ID;
    const byName = activePrincipal.displayName ?? '值班工程师';
    this.alarmRuleRevisions.unshift({
      bundleRevision: this.alarmRuleBundleRevision,
      bundleDigest,
      changeNote,
      source: 'TEMPLATE_ROLLOUT',
      summary,
      ruleCount: this.alarmRules.length,
      publishedAt: nowIso,
      publishedBy: by,
      publishedByName: byName,
    });
    const nodes = this.alarmRules.map((r: Json) => ({
      ruleId: r.ruleId,
      title: r.title,
      severity: r.severity,
      ruleKind: r.ruleKind,
      executionTarget: r.executionTarget ?? 'CLOUD',
      hopDepth: Array.isArray(r.dependsOnRuleIds) && r.dependsOnRuleIds.length > 0 ? 1 : 0,
      dependsOnRuleIds: Array.isArray(r.dependsOnRuleIds) ? r.dependsOnRuleIds : [],
      actionCount: Array.isArray(r.actions) ? r.actions.length : 0,
    }));
    const edges = this.alarmRules.flatMap((r: Json) =>
      (Array.isArray(r.dependsOnRuleIds) ? r.dependsOnRuleIds : []).map((depId: string) => ({
        fromRuleId: depId,
        toRuleId: r.ruleId,
      })),
    );
    return {
      bundleRevision: this.alarmRuleBundleRevision,
      bundleDigest,
      source: 'TEMPLATE_ROLLOUT',
      changed: changedRuleIds.length > 0,
      changeNote,
      publishedAt: nowIso,
      publishedBy: by,
      publishedByName: byName,
      summary,
      graph: {
        nodes,
        edges,
        topologicalOrder: this.alarmRules.map((r: Json) => r.ruleId),
        maxHopDepth: edges.length > 0 ? 1 : 0,
      },
      items: structuredClone(this.alarmRules),
    };
  }

  private authorizeAlarmRulePublish(path: string, csrfToken: string | undefined): { status: number; body: Json } | null {
    const activePrincipal = this.principalOverride ?? principal;
    const expectedCsrf = activePrincipal.session?.csrfToken ?? principal.session.csrfToken;
    if (!csrfToken || csrfToken !== expectedCsrf) {
      return {
        status: 403,
        body: {
          type: 'about:blank',
          title: 'Forbidden',
          status: 403,
          detail: 'CSRF token required.',
          instance: path,
          code: 'CSRF_INVALID',
          traceId: '0'.repeat(32),
          retryable: false,
        },
      };
    }
    const caps: string[] = activePrincipal.authorization?.capabilities ?? [];
    if (!caps.includes('schedule.manage')) {
      return {
        status: 403,
        body: {
          type: 'about:blank',
          title: 'Forbidden',
          status: 403,
          detail: 'Missing schedule.manage capability.',
          instance: path,
          code: 'FORBIDDEN',
          traceId: '0'.repeat(32),
          retryable: false,
        },
      };
    }
    return null;
  }

  private evaluateAlarmRuleBundleDraft(drafts: readonly Json[]): {
    readonly diff: Json;
    readonly compiled: Json[];
    readonly nextDigest: string;
  } {
    const currentById = new Map(this.alarmRules.map((r) => [String(r.ruleId), r]));
    const { compiled, graph, issues } = compileRuleHopDepths(drafts);
    const nextById = new Map(compiled.map((r) => [String(r.ruleId), r]));
    const addedRuleIds: string[] = [];
    const changedRuleIds: string[] = [];
    const unchangedRuleIds: string[] = [];
    const retiredRuleIds: string[] = [];
    const changes: Json[] = [];

    for (const nextRule of compiled) {
      const id = String(nextRule.ruleId);
      const prevRule = currentById.get(id);
      if (!prevRule) {
        addedRuleIds.push(id);
        changes.push({ ruleId: id, title: nextRule.title, change: 'ADDED', changedFields: [], after: nextRule });
        continue;
      }
      const changedFields = buildRuleDiffFields(prevRule, nextRule);
      if (changedFields.length > 0) {
        changedRuleIds.push(id);
        changes.push({ ruleId: id, title: nextRule.title, change: 'CHANGED', changedFields, before: prevRule, after: nextRule });
      } else {
        unchangedRuleIds.push(id);
        changes.push({ ruleId: id, title: nextRule.title, change: 'UNCHANGED', changedFields: [], before: prevRule, after: nextRule });
      }
    }

    for (const prevRule of this.alarmRules) {
      const id = String(prevRule.ruleId);
      if (!nextById.has(id)) {
        retiredRuleIds.push(id);
        const hasActive = this.alarms.some((a) => a.condition === 'ACTIVE' && (a.ruleId === id || a.title === prevRule.title));
        changes.push({
          ruleId: id,
          title: prevRule.title,
          change: 'RETIRED',
          changedFields: [],
          willClearActiveAlarm: hasActive,
          before: prevRule,
        });
      }
    }

    const changeById = new Map(changes.map((c) => [String(c.ruleId), c.change]));
    const enrichedGraph = {
      ...graph,
      nodes: (graph.nodes as Json[]).map((n) => ({
        ...n,
        ...(changeById.has(String(n.ruleId)) ? { change: changeById.get(String(n.ruleId)) } : {}),
      })),
    };
    const nextDigest = digestAlarmRules(compiled);
    const summary = {
      added: addedRuleIds.length,
      changed: changedRuleIds.length,
      unchanged: unchangedRuleIds.length,
      retired: retiredRuleIds.length,
      addedRuleIds,
      changedRuleIds,
      unchangedRuleIds,
      retiredRuleIds,
    };
    return {
      compiled,
      nextDigest,
      diff: {
        valid: issues.length === 0,
        currentRevision: this.alarmRuleBundleRevision,
        currentDigest: this.alarmRuleBundleDigest,
        nextDigest,
        summary,
        changes,
        graph: enrichedGraph,
        issues,
      },
    };
  }

  private applyAlarmRuleBundleRevision(
    drafts: readonly Json[],
    source: 'WEB_WORKBENCH' | 'ROLLBACK',
    changeNote: string | undefined,
    rolledBackFromRevision: number | undefined,
    now: string,
  ): Json {
    const activePrincipal = this.principalOverride ?? principal;
    const { diff, compiled, nextDigest } = this.evaluateAlarmRuleBundleDraft(drafts);
    const changed = diff.summary.added > 0 || diff.summary.changed > 0 || diff.summary.retired > 0 || nextDigest !== this.alarmRuleBundleDigest;
    const nextRevision = this.alarmRuleBundleRevision + 1;
    this.alarmRules = structuredClone(compiled);
    this.alarmRuleBundleRevision = nextRevision;
    this.alarmRuleBundleDigest = nextDigest;
    this.alarmRuleRevisionSnapshots.set(nextRevision, structuredClone(compiled));
    this.alarmRuleRevisions.unshift({
      bundleRevision: nextRevision,
      bundleDigest: nextDigest,
      ...(changeNote ? { changeNote } : {}),
      source,
      ...(rolledBackFromRevision ? { rolledBackFromRevision } : {}),
      summary: diff.summary,
      ruleCount: compiled.length,
      publishedAt: now,
      publishedBy: activePrincipal.principalId ?? principal.principalId,
      publishedByName: activePrincipal.principal?.displayName ?? principal.principal.displayName,
    });
    return {
      bundleRevision: nextRevision,
      bundleDigest: nextDigest,
      source,
      changed,
      ...(rolledBackFromRevision ? { rolledBackFromRevision } : {}),
      ...(changeNote ? { changeNote } : {}),
      publishedAt: now,
      publishedBy: activePrincipal.principalId ?? principal.principalId,
      publishedByName: activePrincipal.principal?.displayName ?? principal.principal.displayName,
      summary: diff.summary,
      graph: diff.graph,
      items: structuredClone(compiled),
    };
  }

  /** Withdraws the commands not yet dispatched on these devices, as leaving auto control or locking does. */
  private withdraw(deviceIds: readonly string[] | null, now: string): string[] {
    return this.commands
      .filter((command) => ['AWAITING_APPROVAL', 'QUEUED'].includes(command.status) && (deviceIds === null || deviceIds.includes(command.deviceId)))
      .map((command) => { advance(command, 'CANCELLED', now); return command.commandId; });
  }

  private updateControlMode(input: Json, now: string): { status?: number; body: unknown } {
    if (!input.reason?.trim()) return { status: 400, body: { status: 400, code: 'CONTROL_EXIT_REQUEST_INVALID', detail: 'The control state mutation is invalid.' } };
    if (input.expectedRevision !== undefined && input.expectedRevision !== this.controlState.revision) {
      return { status: 409, body: { status: 409, code: 'REGISTRY_REVISION_CONFLICT', detail: 'The expected control state revision is stale.' } };
    }
    if (input.controlMode === 'SAFE_SHUTDOWN_EXIT' && this.commands.some((command) => ['DISPATCHING', 'OUTCOME_UNKNOWN'].includes(command.status))) {
      return { status: 409, body: { status: 409, code: 'SAFE_SHUTDOWN_PRECONDITION_FAILED', detail: 'Commands are still dispatching or awaiting reconciliation.' } };
    }
    const cancelled = this.controlState.controlMode === 'REMOTE_AUTO' && input.controlMode !== 'REMOTE_AUTO' ? this.withdraw(null, now) : [];
    this.controlState = { ...this.controlState, controlMode: input.controlMode, reason: input.reason, updatedBy: MY_ID, updatedByName: principal.principal.displayName, updatedAt: now, revision: this.controlState.revision + 1 };
    return { body: { ...this.controlState, cancelledCommandIds: cancelled } };
  }

  private updateControlLock(assetId: string, input: Json, now: string): { status?: number; body: unknown } {
    if (!input.reason?.trim()) return { status: 400, body: { status: 400, code: 'CONTROL_EXIT_REQUEST_INVALID', detail: 'The control state mutation is invalid.' } };
    const current = this.controlState.assetLocks.find((lock: Json) => lock.assetId === assetId);
    if (current && input.expectedRevision !== undefined && input.expectedRevision !== current.revision) {
      return { status: 409, body: { status: 409, code: 'REGISTRY_REVISION_CONFLICT', detail: 'The expected control lock revision is stale.' } };
    }
    const boundDeviceIds: string[] = Array.from(new Set<string>(this.assetModel.relationships
      .filter((relationship: Json) => relationship.role === 'CONTROLS' && relationship.toId === assetId)
      .map((relationship: Json) => this.assetModel.telemetryPoints.find((point: Json) => point.id === relationship.fromId)?.reportingDeviceId)
      .filter(Boolean)));
    const lock = { siteId: SITE_ID, assetId, lockMode: input.lockMode, reason: input.reason, updatedBy: MY_ID, updatedByName: principal.principal.displayName, updatedAt: now, revision: (current?.revision ?? 0) + 1, boundDeviceIds };
    this.controlState = { ...this.controlState, assetLocks: [...this.controlState.assetLocks.filter((item: Json) => item.assetId !== assetId), lock] };
    const cancelled = input.lockMode === 'UNLOCKED' ? [] : this.withdraw(boundDeviceIds, now);
    return { body: { ...lock, cancelledCommandIds: cancelled } };
  }

  // Site shutdown as the gateway runs it: every mode needs a reason and the authenticator code;
  // the plant and emergency modes switch the Site to safe exit and withdraw what is not dispatched.
  private shutdownSite(input: Json, now: string): { status?: number; body: unknown } {
    const refuse = (status: number, code: string, detail: string, reason?: string) => ({
      status,
      body: reason ? { status, code, detail, reason } : { status, code, detail },
    });
    if (!input.reason?.trim()) return refuse(400, 'CONTROL_EXIT_REQUEST_INVALID', 'reason is required.');
    if (this.stepUpFailureReason) {
      return refuse(428, 'STEP_UP_REQUIRED', 'Site shutdown failed step-up verification.', this.stepUpFailureReason);
    }
    if (!/^\d{6}$/.test(input.verificationCode ?? '')) return refuse(428, 'STEP_UP_REQUIRED', 'Site shutdown requires a 6-digit verificationCode.');
    if (input.expectedRevision !== undefined && input.expectedRevision !== this.controlState.revision) {
      return refuse(409, 'REGISTRY_REVISION_CONFLICT', 'The expected control state revision is stale.');
    }
    const points: Json[] = this.assetModel.telemetryPoints;
    const assets: Json[] = this.assetModel.assets;
    const chillers = assets.filter((asset) => asset.assetType === 'CHILLER');
    const submit = (count: number) => Array.from({ length: count }, (_, index) => `0190c000-0000-7000-8000-${String(this.writes.length * 10 + index).padStart(12, '0')}`);
    if (input.mode === 'ABORT_UNIT_SEQUENCE') {
      const chiller = chillers.find((asset) => asset.code.toLowerCase() === String(input.unitCode ?? '').toLowerCase());
      if (!chiller) return refuse(400, 'CONTROL_EXIT_REQUEST_INVALID', 'unitCode did not match an active CHILLER asset on this Site.');
      const deviceIds = this.assetModel.relationships
        .filter((relationship: Json) => relationship.role === 'CONTROLS' && relationship.toId === chiller.id)
        .map((relationship: Json) => points.find((point) => point.id === relationship.fromId)?.reportingDeviceId)
        .filter(Boolean);
      const cancelled = this.withdraw(deviceIds, now);
      return { body: { siteControlState: this.controlState, mode: input.mode, cancelledCommandIds: cancelled, submittedCommandIds: submit(1), deferredHoldingAssetIds: [] } };
    }
    if (input.mode === 'EMERGENCY_DO_RELEASE') {
      if (input.confirmEmergencyDoRelease !== true) return refuse(400, 'CONTROL_EXIT_REQUEST_INVALID', 'confirmEmergencyDoRelease must be explicitly true.');
      if (!points.some((point) => point.sourceMetadata?.actuationMode === 'EMERGENCY_DO_RELEASE')) {
        return refuse(409, 'EMERGENCY_DO_RELEASE_UNAVAILABLE', 'This Site has no active EMERGENCY_DO_RELEASE command point.');
      }
    } else if (input.mode !== 'PLANT_SAFE_SHUTDOWN') {
      return refuse(400, 'CONTROL_EXIT_REQUEST_INVALID', 'mode is invalid.');
    }
    const cancelled = this.withdraw(null, now);
    this.controlState = { ...this.controlState, controlMode: 'SAFE_SHUTDOWN_EXIT', reason: input.reason, updatedBy: MY_ID, updatedByName: principal.principal.displayName, updatedAt: now, revision: this.controlState.revision + 1 };
    const auxiliaries = assets.filter((asset) => ['CHILLED_WATER_PUMP', 'COOLING_WATER_PUMP', 'COOLING_TOWER'].includes(asset.assetType));
    const plant = input.mode === 'PLANT_SAFE_SHUTDOWN';
    return {
      body: {
        siteControlState: this.controlState,
        mode: input.mode,
        cancelledCommandIds: cancelled,
        submittedCommandIds: submit(plant ? chillers.length : 1),
        // The recorded chiller is still running, so its pumps and tower wait for it to stop.
        deferredHoldingAssetIds: plant ? auxiliaries.map((asset) => asset.id) : [],
      },
    };
  }

  private submitCommand(input: Json, now: string): Json {
    const point = this.assetModel.telemetryPoints.find((candidate: Json) => candidate.id === input.commandPointId);
    const capability: string = point.sourceMetadata.capability;
    const risk = HIGH_RISK.includes(capability) ? 'HIGH' : 'LOW';
    const command: Json = {
      schemaVersion: 1, commandId: `ec61c2dc-2d2c-4933-8fb7-${String(this.commands.length + 1).padStart(12, '0')}`, siteId: SITE_ID, deviceId: point.reportingDeviceId, pointId: point.id,
      capability, status: 'SUBMITTED', risk, priorityTier: input.priorityTier ?? 'MANUAL_OVERRIDE', commandSource: input.commandSource ?? 'OPERATOR',
      approvalPolicy: risk === 'LOW' ? 'NONE' : 'SINGLE_APPROVER',
      approvalCount: 0, requiredApprovalCount: risk === 'LOW' ? 0 : 1, parameters: input.parameters, transitions: [],
      createdAt: now, updatedAt: now,
    };
    advance(command, 'SUBMITTED', now);
    advance(command, risk === 'LOW' ? 'SUCCEEDED' : 'AWAITING_APPROVAL', now);
    this.commands.unshift(command);
    return command;
  }

  // The recorded loop still runs below the rule's threshold. As the FDD owner does, the evaluation
  // reads the window of the rule revision in effect now, judges it only when the plant operated for
  // the rule's share of it, and a finding for the same asset and revision from the last 24 hours
  // makes the condition ongoing rather than new.
  private evaluateLowDeltaT(input: Json, now: string): Json {
    const rule = this.fddRule!;
    const recorded = fixture<Json>('fdd-findings.json').items[0];
    const operatingMinutes = this.fddOperatingMinutes ?? rule.windowMinutes;
    const operatingShare = operatingMinutes / rule.windowMinutes;
    if (operatingShare < rule.operatingGates.minimumOperatingShare) {
      const window = { minutes: rule.windowMinutes, operatingMinutes, lowMinutes: 0, operatingShare, lowShare: 0 };
      return { status: 'NOT_OPERATING', deltaTC: recorded.observedValue, rule, window };
    }
    const low = recorded.observedValue < rule.minimumDeltaTC;
    const window = { minutes: rule.windowMinutes, operatingMinutes, lowMinutes: low ? operatingMinutes : 0, operatingShare, lowShare: low ? 1 : 0 };
    const evaluationFrom = new Date(Date.parse(now) - rule.windowMinutes * 60_000).toISOString();
    const finding = {
      ...recorded, id: `finding-${this.findings.length + 1}`, assetId: input.assetId, evaluationFrom, evaluationTo: now,
      ruleRevisionId: rule.revisionId, thresholdValue: rule.minimumDeltaTC, createdAt: now,
    };
    if (!low) return { status: 'CLEAR', deltaTC: finding.observedValue, rule, window };
    const open = this.findings.find((candidate) => candidate.assetId === input.assetId && candidate.ruleRevisionId === rule.revisionId
      && Date.parse(candidate.evaluationTo) >= Date.parse(now) - 86_400_000);
    if (open) return { status: 'ONGOING', deltaTC: finding.observedValue, rule, window, finding: open };
    this.findings.unshift(finding);
    return { status: 'FINDING', deltaTC: finding.observedValue, rule, window, finding };
  }

  // The Registry owner's weekly Operating Schedule and full-day Operating Exceptions.
  private schedules(method: string, path: string, query: URLSearchParams, body: Json | null, now: string): { status?: number; body: unknown } | undefined {
    const schedulePath = `/api/v1/sites/${SITE_ID}/operating-schedule`;
    const exceptionsPath = `/api/v1/sites/${SITE_ID}/operating-exceptions`;
    if (path !== schedulePath && !path.startsWith(exceptionsPath)) return undefined;

    const refuse = (status: number, code: string, detail: string) => ({
      status,
      body: { type: 'about:blank', title: 'Operating schedule refused', status, detail, instance: path, code, traceId: '0'.repeat(32), retryable: false },
    });
    const activePrincipal = this.principalOverride ?? principal;
    const actor: string = activePrincipal.principalId;
    const actorDisplay: string = activePrincipal.principal.displayName;
    const capabilities: string[] = activePrincipal.authorization.capabilities ?? [];

    if (method === 'GET' && path === schedulePath) {
      return { body: this.operatingSchedule };
    }

    if (method === 'PUT' && path === schedulePath) {
      if (!capabilities.includes('schedule.manage')) {
        return refuse(403, 'CAPABILITY_DENIED', 'schedule.manage is required.');
      }
      if (body?.meta?.expectedRevision !== this.operatingSchedule.revision) {
        return refuse(409, 'REGISTRY_REVISION_CONFLICT', 'operating schedule revision conflict');
      }
      const rawSlots: Json[] = body?.slots ?? [];
      for (let day = 1; day <= 7; day += 1) {
        const daySlots = rawSlots.filter((s) => s.dayOfWeek === day).sort((a, b) => a.startMinute - b.startMinute);
        for (let i = 1; i < daySlots.length; i += 1) {
          if (daySlots[i].startMinute < daySlots[i - 1].endMinute) {
            return refuse(409, 'REGISTRY_BINDING_CONFLICT', 'overlapping slots within same dayOfWeek');
          }
        }
      }
      const nextRev = (this.operatingSchedule.revision as number) + 1;
      this.operatingSchedule = {
        ...this.operatingSchedule,
        id: this.operatingSchedule.id ?? '01950000-0000-7000-8000-000000000001',
        name: body?.name,
        preCoolLeadMinutes: body?.preCoolLeadMinutes,
        coastDownLagMinutes: body?.coastDownLagMinutes,
        revision: nextRev,
        updatedBy: actor,
        updatedAt: now,
        slots: rawSlots.map((slot, index) => ({
          id: `01950000-0001-7000-8000-${String(nextRev * 100 + index + 1).padStart(12, '0')}`,
          dayOfWeek: slot.dayOfWeek,
          startMinute: slot.startMinute,
          endMinute: slot.endMinute,
          ...(slot.targetSupplyTempC !== undefined ? { targetSupplyTempC: slot.targetSupplyTempC } : {}),
          ...(slot.spanGroupId ? { spanGroupId: slot.spanGroupId } : {}),
        })),
      };
      return { body: this.operatingSchedule };
    }

    if (method === 'GET' && path === exceptionsPath) {
      const from = query.get('from');
      const to = query.get('to');
      const status = query.get('status');
      const items = this.operatingExceptions.filter((item) =>
        (!status || item.status === status) &&
        (!from || item.endDate >= from) &&
        (!to || item.startDate <= to));
      return { body: { items } };
    }

    if (method === 'POST' && path === exceptionsPath) {
      const autoApprove = Boolean(body?.autoApprove);
      if (autoApprove && !capabilities.includes('schedule.manage')) {
        return refuse(403, 'OPERATING_EXCEPTION_FORBIDDEN', 'autoApprove requires schedule.manage.');
      }
      if (!capabilities.includes('schedule.request') && !capabilities.includes('schedule.manage')) {
        return refuse(403, 'CAPABILITY_DENIED', 'schedule.request is required.');
      }
      if (autoApprove) {
        const overlaps = this.operatingExceptions.some(
          (other) => other.status === 'APPROVED' && other.startDate <= body!.endDate && other.endDate >= body!.startDate,
        );
        if (overlaps) {
          return refuse(409, 'REGISTRY_BINDING_CONFLICT', 'date range overlaps an existing approved operating exception');
        }
      }
      const created: Json = {
        id: `01950000-0002-7000-8000-${String(this.operatingExceptions.length + 1).padStart(12, '0')}`,
        tenantId: principal.context.tenantId,
        siteId: SITE_ID,
        title: body?.title,
        kind: body?.kind,
        startDate: body?.startDate,
        endDate: body?.endDate,
        replacementSlots: body?.replacementSlots ?? [],
        reason: body?.meta?.reason ?? '',
        status: autoApprove ? 'APPROVED' : 'PENDING_APPROVAL',
        requestedBy: actor,
        requestedByDisplay: actorDisplay,
        decidedBy: autoApprove ? actor : null,
        decidedByDisplay: autoApprove ? actorDisplay : null,
        decidedAt: autoApprove ? now : null,
        decisionNote: '',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      };
      this.operatingExceptions.unshift(created);
      return { status: 201, body: created };
    }

    const decideMatch = path.match(new RegExp(`^${exceptionsPath}/([^/]+)/decide$`));
    if (method === 'POST' && decideMatch) {
      const target = this.operatingExceptions.find((item) => item.id === decideMatch[1]);
      if (!target) return refuse(404, 'RESOURCE_NOT_FOUND', 'operating exception not found');
      if (body?.meta?.expectedRevision !== target.revision) {
        return refuse(409, 'REGISTRY_REVISION_CONFLICT', 'operating exception revision conflict');
      }
      const decision: string = body?.decision;
      if (decision === 'APPROVE' || decision === 'REJECT') {
        if (!capabilities.includes('schedule.manage')) {
          return refuse(403, 'OPERATING_EXCEPTION_FORBIDDEN', 'schedule.manage is required to approve or reject');
        }
        if (target.status !== 'PENDING_APPROVAL') {
          return refuse(409, 'OPERATING_EXCEPTION_STATE_CONFLICT', 'only PENDING_APPROVAL exceptions can be approved or rejected');
        }
        if (decision === 'APPROVE') {
          const overlaps = this.operatingExceptions.some(
            (other) => other.id !== target.id && other.status === 'APPROVED'
              && other.startDate <= target.endDate && other.endDate >= target.startDate,
          );
          if (overlaps) {
            return refuse(409, 'REGISTRY_BINDING_CONFLICT', 'date range overlaps an existing approved operating exception');
          }
          target.status = 'APPROVED';
        } else {
          target.status = 'REJECTED';
        }
      } else if (decision === 'CANCEL') {
        if (target.status === 'PENDING_APPROVAL') {
          if (!capabilities.includes('schedule.manage') && target.requestedBy !== actor) {
            return refuse(403, 'OPERATING_EXCEPTION_FORBIDDEN', 'only requester or manager can cancel pending exception');
          }
        } else if (target.status === 'APPROVED') {
          if (!capabilities.includes('schedule.manage')) {
            return refuse(403, 'OPERATING_EXCEPTION_FORBIDDEN', 'schedule.manage is required to cancel approved exception');
          }
        } else {
          return refuse(409, 'OPERATING_EXCEPTION_STATE_CONFLICT', 'exception cannot be cancelled in current state');
        }
        target.status = 'CANCELLED';
      }
      target.decidedBy = actor;
      target.decidedByDisplay = actorDisplay;
      target.decidedAt = now;
      target.decisionNote = body?.decisionNote ?? '';
      target.revision += 1;
      target.updatedAt = now;
      return { body: target };
    }

    return undefined;
  }

  // The Registry owner's Monthly Electricity Budgets and Utility Bills.
  private electricityBilling(method: string, path: string, query: URLSearchParams, body: Json | null, now: string): { status?: number; body: unknown } | undefined {
    const budgetsPath = `/api/v1/sites/${SITE_ID}/electricity-budgets`;
    const billsPath = `/api/v1/sites/${SITE_ID}/utility-bills`;
    if (path !== budgetsPath && !path.startsWith(billsPath)) return undefined;

    const refuse = (status: number, code: string, detail: string) => ({
      status,
      body: { type: 'about:blank', title: 'Electricity billing refused', status, detail, instance: path, code, traceId: '0'.repeat(32), retryable: false },
    });
    const activePrincipal = this.principalOverride ?? principal;
    const actor: string = activePrincipal.principalId;
    const actorDisplay: string = activePrincipal.principal.displayName;
    const capabilities: string[] = activePrincipal.authorization.capabilities ?? [];

    if (method === 'GET' && path === budgetsPath) {
      const billingMonth = query.get('billingMonth');
      const fromMonth = query.get('fromMonth');
      const toMonth = query.get('toMonth');
      const items = this.electricityBudgets
        .filter((item) =>
          (!billingMonth || item.billingMonth === billingMonth) &&
          (!fromMonth || item.billingMonth >= fromMonth) &&
          (!toMonth || item.billingMonth <= toMonth))
        .sort((a, b) => b.billingMonth.localeCompare(a.billingMonth));
      return { body: { items } };
    }

    if (method === 'PUT' && path === budgetsPath) {
      if (!capabilities.includes('billing.manage')) {
        return refuse(403, 'BILLING_MANAGE_FORBIDDEN', 'billing.manage is required.');
      }
      const existing = this.electricityBudgets.find((item) => item.billingMonth === body?.billingMonth);
      const currentRevision = existing ? (existing.revision as number) : 0;
      if (body?.meta?.expectedRevision !== currentRevision) {
        return refuse(409, 'REGISTRY_REVISION_CONFLICT', 'monthly electricity budget revision conflict');
      }
      if (existing) {
        existing.budgetAmountCny = body?.budgetAmountCny;
        existing.note = body?.note ?? '';
        existing.revision = currentRevision + 1;
        existing.updatedBy = actor;
        existing.updatedByDisplay = actorDisplay;
        existing.updatedAt = now;
        return { body: existing };
      }
      const created: Json = {
        id: `01990000-8000-7000-8000-${String(this.electricityBudgets.length + 1).padStart(12, '0')}`,
        tenantId: principal.context.tenantId,
        siteId: SITE_ID,
        billingMonth: body?.billingMonth,
        budgetAmountCny: body?.budgetAmountCny,
        note: body?.note ?? '',
        revision: 1,
        updatedBy: actor,
        updatedByDisplay: actorDisplay,
        createdAt: now,
        updatedAt: now,
      };
      this.electricityBudgets.unshift(created);
      return { body: created };
    }

    if (method === 'GET' && path === billsPath) {
      const billingMonth = query.get('billingMonth');
      const meterScope = query.get('meterScope');
      const status = query.get('status');
      const items = this.utilityBills
        .filter((item) =>
          (!billingMonth || item.billingMonth === billingMonth) &&
          (!meterScope || item.meterScope === meterScope) &&
          (!status || item.status === status))
        .sort((a, b) => b.billingMonth.localeCompare(a.billingMonth) || b.updatedAt.localeCompare(a.updatedAt));
      return { body: { items } };
    }

    if (method === 'POST' && path === billsPath) {
      if (!capabilities.includes('billing.manage')) {
        return refuse(403, 'BILLING_MANAGE_FORBIDDEN', 'billing.manage is required.');
      }
      if (body?.meta?.expectedRevision !== 0) {
        return refuse(409, 'REGISTRY_REVISION_CONFLICT', 'expectedRevision must be 0 when creating utility bill');
      }
      const created: Json = {
        id: `01990000-9000-7000-8000-${String(this.utilityBills.length + 1).padStart(12, '0')}`,
        tenantId: principal.context.tenantId,
        siteId: SITE_ID,
        billingMonth: body?.billingMonth,
        readingStartDate: body?.readingStartDate,
        readingEndDate: body?.readingEndDate,
        meterScope: body?.meterScope,
        billedEnergyKwh: body?.billedEnergyKwh,
        ...(body?.touBreakdown ? { touBreakdown: body.touBreakdown } : {}),
        energyChargeCny: body?.energyChargeCny,
        basicChargeMode: body?.basicChargeMode,
        basicChargeQuantity: body?.basicChargeMode === 'NONE' ? null : (body?.basicChargeQuantity ?? null),
        basicChargeCny: body?.basicChargeMode === 'NONE' ? 0 : body?.basicChargeCny,
        standardPowerFactor: body?.standardPowerFactor ?? null,
        actualPowerFactor: body?.actualPowerFactor ?? null,
        powerFactorAdjustmentCny: body?.powerFactorAdjustmentCny,
        otherChargesCny: body?.otherChargesCny,
        totalPayableCny: body?.totalPayableCny,
        chillerShareOverrideRatio: body?.meterScope === 'WHOLE_BUILDING' ? (body?.chillerShareOverrideRatio ?? null) : null,
        utilityAccountNo: body?.utilityAccountNo ?? '',
        invoiceNo: body?.invoiceNo ?? '',
        note: body?.note ?? '',
        status: 'DRAFT',
        confirmedBy: null,
        confirmedByDisplay: null,
        confirmedAt: null,
        updatedBy: actor,
        updatedByDisplay: actorDisplay,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      };
      this.utilityBills.unshift(created);
      return { status: 201, body: created };
    }

    const updateMatch = path.match(new RegExp(`^${billsPath}/([^/]+)$`));
    if (method === 'PUT' && updateMatch) {
      if (!capabilities.includes('billing.manage')) {
        return refuse(403, 'BILLING_MANAGE_FORBIDDEN', 'billing.manage is required.');
      }
      const target = this.utilityBills.find((item) => item.id === updateMatch[1]);
      if (!target) return refuse(404, 'RESOURCE_NOT_FOUND', 'utility bill not found');
      if (target.status !== 'DRAFT') {
        return refuse(409, 'UTILITY_BILL_STATE_CONFLICT', 'confirmed utility bill cannot be modified');
      }
      if (body?.meta?.expectedRevision !== target.revision) {
        return refuse(409, 'REGISTRY_REVISION_CONFLICT', 'utility bill revision conflict');
      }
      delete target.touBreakdown;
      Object.assign(target, {
        billingMonth: body?.billingMonth,
        readingStartDate: body?.readingStartDate,
        readingEndDate: body?.readingEndDate,
        meterScope: body?.meterScope,
        billedEnergyKwh: body?.billedEnergyKwh,
        ...(body?.touBreakdown ? { touBreakdown: body.touBreakdown } : {}),
        energyChargeCny: body?.energyChargeCny,
        basicChargeMode: body?.basicChargeMode,
        basicChargeQuantity: body?.basicChargeMode === 'NONE' ? null : (body?.basicChargeQuantity ?? null),
        basicChargeCny: body?.basicChargeMode === 'NONE' ? 0 : body?.basicChargeCny,
        standardPowerFactor: body?.standardPowerFactor ?? null,
        actualPowerFactor: body?.actualPowerFactor ?? null,
        powerFactorAdjustmentCny: body?.powerFactorAdjustmentCny,
        otherChargesCny: body?.otherChargesCny,
        totalPayableCny: body?.totalPayableCny,
        chillerShareOverrideRatio: body?.meterScope === 'WHOLE_BUILDING' ? (body?.chillerShareOverrideRatio ?? null) : null,
        utilityAccountNo: body?.utilityAccountNo ?? '',
        invoiceNo: body?.invoiceNo ?? '',
        note: body?.note ?? '',
        updatedBy: actor,
        updatedByDisplay: actorDisplay,
        revision: (target.revision as number) + 1,
        updatedAt: now,
      });
      return { body: target };
    }

    const confirmMatch = path.match(new RegExp(`^${billsPath}/([^/]+)/confirm$`));
    if (method === 'POST' && confirmMatch) {
      if (!capabilities.includes('billing.manage')) {
        return refuse(403, 'BILLING_MANAGE_FORBIDDEN', 'billing.manage is required.');
      }
      const target = this.utilityBills.find((item) => item.id === confirmMatch[1]);
      if (!target) return refuse(404, 'RESOURCE_NOT_FOUND', 'utility bill not found');
      if (target.status !== 'DRAFT') {
        return refuse(409, 'UTILITY_BILL_STATE_CONFLICT', 'utility bill is already confirmed');
      }
      if (body?.meta?.expectedRevision !== target.revision) {
        return refuse(409, 'REGISTRY_REVISION_CONFLICT', 'utility bill revision conflict');
      }
      const duplicateConfirmed = this.utilityBills.some(
        (other) =>
          other.id !== target.id &&
          other.status === 'CONFIRMED' &&
          other.billingMonth === target.billingMonth &&
          other.meterScope === target.meterScope,
      );
      if (duplicateConfirmed) {
        return refuse(409, 'REGISTRY_BINDING_CONFLICT', 'duplicate confirmed utility bill for same month and meter scope');
      }
      target.status = 'CONFIRMED';
      target.confirmedBy = actor;
      target.confirmedByDisplay = actorDisplay;
      target.confirmedAt = now;
      if (body?.note) target.note = body.note;
      target.updatedBy = actor;
      target.updatedByDisplay = actorDisplay;
      target.revision = (target.revision as number) + 1;
      target.updatedAt = now;
      return { body: target };
    }

    return undefined;
  }

  private accountingProblem(
    path: string,
    status: number,
    code: string,
    title: string,
    detail: string,
  ): { status: number; body: Json } {
    return {
      status,
      body: {
        type: 'about:blank',
        title,
        status,
        detail,
        instance: path,
        code,
        traceId: '0'.repeat(32),
        retryable: false,
      },
    };
  }

  private requireBillingAccountingWrite(
    path: string,
    csrfToken: string | undefined,
    activePrincipal: Json,
  ): { status: number; body: Json } | undefined {
    const expectedCsrf = activePrincipal.session?.csrfToken ?? principal.session.csrfToken;
    if (csrfToken !== expectedCsrf) {
      return this.accountingProblem(path, 403, 'CSRF_TOKEN_INVALID', 'CSRF validation failed', 'CSRF token mismatch.');
    }
    const capabilities: string[] = activePrincipal.authorization?.capabilities ?? [];
    if (!capabilities.includes('billing.manage')) {
      return this.accountingProblem(path, 403, 'BILLING_MANAGE_FORBIDDEN', 'Forbidden', 'billing.manage is required.');
    }
    return undefined;
  }

  private enqueueAccountingRecalcJob(input: {
    readonly activePrincipal: Json;
    readonly granularity: 'HOUR' | 'DAY' | 'MONTH' | 'ALL';
    readonly windowStart: string;
    readonly windowEnd: string;
    readonly reason: string;
    readonly source: 'BACKFILL' | 'MANUAL' | 'TARIFF_CHANGE' | 'RATIO_CHANGE';
    readonly now: string;
  }): Json {
    const job: Json = {
      id: this.nextUuidV7('9200'),
      tenantId: input.activePrincipal.context.tenantId,
      siteId: SITE_ID,
      granularity: input.granularity,
      windowStart: input.windowStart,
      windowEnd: input.windowEnd,
      status: 'PENDING',
      availableAt: input.now,
      requestedBy: input.activePrincipal.principalId,
      requestedByDisplay: input.activePrincipal.principal.displayName,
      reason: input.reason,
      source: input.source,
      attemptCount: 0,
      lastError: '',
      createdAt: input.now,
      updatedAt: input.now,
      finishedAt: null,
    };
    this.accountingRecalcJobs.unshift(job);
    return job;
  }

  private accountingRecalc(
    method: string,
    path: string,
    query: URLSearchParams,
    body: Json | null,
    csrfToken: string | undefined,
    now: string,
  ): { status?: number; body: unknown } | undefined {
    const recalcPath = `/api/v1/sites/${SITE_ID}/accounting/recalculate`;
    const jobsPath = `/api/v1/sites/${SITE_ID}/accounting/recalculate-jobs`;
    if (path !== recalcPath && path !== jobsPath) return undefined;

    const refuse = (status: number, code: string, detail: string) =>
      this.accountingProblem(path, status, code, 'Accounting recalculation refused', detail);
    const activePrincipal = this.principalOverride ?? principal;
    const capabilities: string[] = activePrincipal.authorization.capabilities ?? [];

    if (method === 'GET' && path === jobsPath) {
      const rawLimit = query.get('limit');
      let limit = 50;
      if (rawLimit !== null) {
        if (!/^\d+$/.test(rawLimit)) return refuse(400, 'REGISTRY_QUERY_INVALID', 'limit must be an integer.');
        limit = Number(rawLimit);
        if (limit < 1 || limit > 100) return refuse(400, 'REGISTRY_QUERY_INVALID', 'limit must be between 1 and 100.');
      }
      return { body: { items: this.accountingRecalcJobs.slice(0, limit) } };
    }

    if (method === 'POST' && path === recalcPath) {
      const expectedCsrf = activePrincipal.session?.csrfToken ?? principal.session.csrfToken;
      if (csrfToken !== expectedCsrf) {
        return refuse(403, 'CSRF_TOKEN_INVALID', 'CSRF token mismatch.');
      }
      if (!capabilities.includes('billing.manage') && !capabilities.includes('savings.manage')) {
        return refuse(403, 'ACCOUNTING_RECALC_FORBIDDEN', 'billing.manage or savings.manage is required.');
      }
      const fromDate = typeof body?.fromDate === 'string' ? body.fromDate : '';
      const toDate = typeof body?.toDate === 'string' ? body.toDate : '';
      const rawGranularity = typeof body?.granularity === 'string' && body.granularity.trim() !== '' ? body.granularity.trim() : 'HOUR';
      const granularity = rawGranularity === 'HOUR' || rawGranularity === 'DAY' || rawGranularity === 'MONTH' || rawGranularity === 'ALL'
        ? rawGranularity
        : null;
      const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
        return refuse(400, 'REGISTRY_MUTATION_INVALID', 'fromDate and toDate must be YYYY-MM-DD.');
      }
      const startMs = Date.parse(`${fromDate}T00:00:00+08:00`);
      const endStartMs = Date.parse(`${toDate}T00:00:00+08:00`);
      if (!Number.isFinite(startMs) || !Number.isFinite(endStartMs) || endStartMs < startMs) {
        return refuse(400, 'REGISTRY_MUTATION_INVALID', 'fromDate must be on or before toDate.');
      }
      const endMs = endStartMs + DAY_MS;
      if (endMs - startMs > 90 * DAY_MS) {
        return refuse(400, 'REGISTRY_MUTATION_INVALID', 'recalculation range cannot exceed 90 days.');
      }
      if (!granularity) {
        return refuse(400, 'REGISTRY_MUTATION_INVALID', 'unsupported granularity.');
      }
      if (!reason || reason.length > 1000) {
        return refuse(400, 'REGISTRY_MUTATION_INVALID', 'reason must be 1 to 1000 characters.');
      }
      const job = this.enqueueAccountingRecalcJob({
        activePrincipal,
        granularity,
        windowStart: new Date(startMs).toISOString(),
        windowEnd: new Date(endMs).toISOString(),
        reason,
        source: 'MANUAL',
        now,
      });
      return { status: 202, body: job };
    }

    return undefined;
  }

  private accountingHolidaysEndpoint(
    method: string,
    path: string,
    query: URLSearchParams,
    body: Json | null,
    csrfToken: string | undefined,
    now: string,
  ): { status?: number; body: unknown } | undefined {
    const match = path.match(/^\/api\/v1\/sites\/([^/]+)\/accounting\/holidays(?:\/([^/]+))?$/);
    if (!match) return undefined;
    const siteId = decodeURIComponent(match[1]!);
    const holidayDate = match[2] ? decodeURIComponent(match[2]) : null;
    if (siteId !== SITE_ID) {
      return this.accountingProblem(path, 404, 'RESOURCE_NOT_FOUND', 'Resource not found', 'Site not found.');
    }

    const activePrincipal = this.principalOverride ?? principal;
    const capabilities: string[] = activePrincipal.authorization?.capabilities ?? [];

    if (method === 'GET' && holidayDate === null) {
      if (!capabilities.includes('site.read')) {
        return this.accountingProblem(path, 403, 'FORBIDDEN', 'Forbidden', 'site.read is required.');
      }
      const year = query.get('year')?.trim();
      if (year && !/^\d{4}$/.test(year)) {
        return this.accountingProblem(path, 400, 'REGISTRY_QUERY_INVALID', 'Invalid query', 'year must be YYYY.');
      }
      const items = this.accountingHolidays
        .filter((item) => !year || String(item.holidayDate).startsWith(`${year}-`))
        .sort((left, right) => String(left.holidayDate).localeCompare(String(right.holidayDate)));
      return { body: { items } };
    }

    if (holidayDate === null) return undefined;

    if (method === 'PUT') {
      const denied = this.requireBillingAccountingWrite(path, csrfToken, activePrincipal);
      if (denied) return denied;
      if (!isValidCalendarDate(holidayDate)) {
        return this.accountingProblem(path, 400, 'REGISTRY_MUTATION_INVALID', 'Invalid holiday date', 'date must be a valid YYYY-MM-DD calendar date.');
      }
      const dayType = typeof body?.dayType === 'string' ? body.dayType.trim() : '';
      if (!['HOLIDAY', 'SPECIAL_DAY', 'WEEKDAY', 'WEEKEND'].includes(dayType)) {
        return this.accountingProblem(path, 400, 'REGISTRY_MUTATION_INVALID', 'Invalid dayType', 'dayType must be HOLIDAY, SPECIAL_DAY, WEEKDAY, or WEEKEND.');
      }
      if (body?.label !== undefined && body.label !== null && typeof body.label !== 'string') {
        return this.accountingProblem(path, 400, 'REGISTRY_MUTATION_INVALID', 'Invalid label', 'label must be a string.');
      }
      const label = typeof body?.label === 'string' ? body.label.trim() : '';
      if (label.length > 200) {
        return this.accountingProblem(path, 400, 'REGISTRY_MUTATION_INVALID', 'Invalid label', 'label must be at most 200 characters.');
      }

      let row = this.accountingHolidays.find((item) => item.holidayDate === holidayDate);
      if (row) {
        row.dayType = dayType;
        row.label = label;
        row.revision = Number(row.revision) + 1;
        row.updatedAt = now;
      } else {
        row = {
          id: this.nextUuidV7('9300'),
          tenantId: activePrincipal.context.tenantId,
          siteId: SITE_ID,
          holidayDate,
          dayType,
          label,
          revision: 1,
          createdAt: now,
          updatedAt: now,
        };
        this.accountingHolidays.push(row);
      }
      const startMs = Date.parse(`${holidayDate}T00:00:00+08:00`);
      const job = this.enqueueAccountingRecalcJob({
        activePrincipal,
        granularity: 'ALL',
        windowStart: new Date(startMs).toISOString(),
        windowEnd: new Date(startMs + DAY_MS).toISOString(),
        reason: `更新站点节假日日历 ${holidayDate}（${dayType}）`,
        source: 'TARIFF_CHANGE',
        now,
      });
      return { body: { ...row, recalcJobId: job.id } };
    }

    if (method === 'DELETE') {
      const denied = this.requireBillingAccountingWrite(path, csrfToken, activePrincipal);
      if (denied) return denied;
      if (!isValidCalendarDate(holidayDate)) {
        return this.accountingProblem(path, 400, 'REGISTRY_MUTATION_INVALID', 'Invalid holiday date', 'date must be a valid YYYY-MM-DD calendar date.');
      }
      const index = this.accountingHolidays.findIndex((item) => item.holidayDate === holidayDate);
      if (index < 0) {
        return this.accountingProblem(path, 404, 'RESOURCE_NOT_FOUND', 'Resource not found', 'Holiday override not found.');
      }
      this.accountingHolidays.splice(index, 1);
      const startMs = Date.parse(`${holidayDate}T00:00:00+08:00`);
      const job = this.enqueueAccountingRecalcJob({
        activePrincipal,
        granularity: 'ALL',
        windowStart: new Date(startMs).toISOString(),
        windowEnd: new Date(startMs + DAY_MS).toISOString(),
        reason: `删除站点节假日日历 ${holidayDate}`,
        source: 'TARIFF_CHANGE',
        now,
      });
      return { body: { holidayDate, deleted: true, recalcJobId: job.id } };
    }

    return undefined;
  }

  private accountingMeterRatiosEndpoint(
    method: string,
    path: string,
    query: URLSearchParams,
    body: Json | null,
    csrfToken: string | undefined,
    now: string,
  ): { status?: number; body: unknown } | undefined {
    const retireMatch = path.match(/^\/api\/v1\/sites\/([^/]+)\/accounting\/meter-ratios\/([^/]+)\/retire$/);
    const listMatch = retireMatch ? null : path.match(/^\/api\/v1\/sites\/([^/]+)\/accounting\/meter-ratios$/);
    if (!retireMatch && !listMatch) return undefined;

    const siteId = decodeURIComponent((retireMatch ? retireMatch[1] : listMatch![1])!);
    if (siteId !== SITE_ID) {
      return this.accountingProblem(path, 404, 'RESOURCE_NOT_FOUND', 'Resource not found', 'Site not found.');
    }

    const activePrincipal = this.principalOverride ?? principal;
    const capabilities: string[] = activePrincipal.authorization?.capabilities ?? [];

    if (listMatch && method === 'GET') {
      if (!capabilities.includes('site.read')) {
        return this.accountingProblem(path, 403, 'FORBIDDEN', 'Forbidden', 'site.read is required.');
      }
      const pointId = query.get('pointId')?.trim();
      const includeSuperseded = query.get('includeSuperseded') === 'true';
      const items = this.meterRatioVersions
        .filter((item) =>
          (includeSuperseded || item.status !== 'SUPERSEDED')
          && (!pointId || item.pointId === pointId))
        .sort((left, right) => Date.parse(String(right.effectiveFrom)) - Date.parse(String(left.effectiveFrom)));
      return { body: { items } };
    }

    if (listMatch && method === 'POST') {
      const denied = this.requireBillingAccountingWrite(path, csrfToken, activePrincipal);
      if (denied) return denied;
      const pointId = typeof body?.pointId === 'string' ? body.pointId.trim() : '';
      const ctRatio = Number(body?.ctRatio);
      const ptRatio = body?.ptRatio === undefined ? 1 : Number(body.ptRatio);
      const meterMultiplier = body?.meterMultiplier === undefined || body.meterMultiplier === null ? 1 : Number(body.meterMultiplier);
      const ratioApplicationMode = typeof body?.ratioApplicationMode === 'string' && body.ratioApplicationMode.trim() !== ''
        ? body.ratioApplicationMode.trim()
        : 'PLATFORM_APPLIED';
      const readingUnit = typeof body?.readingUnit === 'string' && body.readingUnit.trim() !== ''
        ? body.readingUnit.trim()
        : 'kWh';
      const rawEffectiveFrom = typeof body?.effectiveFrom === 'string' ? body.effectiveFrom.trim() : '';
      const fromMs = Date.parse(rawEffectiveFrom);
      const rawEffectiveTo = body?.effectiveTo === undefined || body.effectiveTo === null ? '' : String(body.effectiveTo).trim();
      const toMs = rawEffectiveTo === '' ? null : Date.parse(rawEffectiveTo);

      if (
        !pointId
        || !Number.isFinite(ctRatio) || ctRatio <= 0
        || !Number.isFinite(ptRatio) || ptRatio <= 0
        || !Number.isFinite(meterMultiplier) || meterMultiplier <= 0
        || !['DEVICE_APPLIED', 'EDGE_APPLIED', 'PLATFORM_APPLIED'].includes(ratioApplicationMode)
        || !['Wh', 'kWh', 'MWh', 'GJ', 'MJ', 'RTh'].includes(readingUnit)
        || !Number.isFinite(fromMs)
        || (toMs !== null && (!Number.isFinite(toMs) || toMs <= fromMs))
      ) {
        return this.accountingProblem(path, 400, 'REGISTRY_MUTATION_INVALID', 'Invalid meter ratio payload', 'ctRatio, ptRatio, effectiveFrom, and effectiveTo must be valid.');
      }

      const effectiveFrom = new Date(fromMs).toISOString();
      const effectiveTo = toMs === null ? null : new Date(toMs).toISOString();
      const overlaps = this.meterRatioVersions.some((existing) =>
        existing.status === 'RELEASED'
        && existing.pointId === pointId
        && intervalsOverlap(effectiveFrom, effectiveTo, String(existing.effectiveFrom), existing.effectiveTo ?? null));
      if (overlaps) {
        return this.accountingProblem(
          path,
          409,
          'METER_RATIO_OVERLAP',
          'Meter ratio version overlaps',
          'The requested effective window overlaps an existing meter ratio version.',
        );
      }

      const cloudMultiplier = ratioApplicationMode === 'PLATFORM_APPLIED'
        ? Number((ctRatio * ptRatio * meterMultiplier).toFixed(8))
        : 1;
      const created: Json = {
        id: this.nextUuidV7('9350'),
        tenantId: activePrincipal.context.tenantId,
        siteId: SITE_ID,
        meterBindingId: typeof body?.meterBindingId === 'string' && body.meterBindingId.trim() ? body.meterBindingId.trim() : null,
        pointId,
        ctRatio,
        ptRatio,
        meterMultiplier,
        cloudMultiplier,
        ratioApplicationMode,
        readingUnit,
        effectiveFrom,
        effectiveTo,
        status: 'RELEASED',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      };
      this.meterRatioVersions.unshift(created);
      const windowEndMs = effectiveTo ? Date.parse(effectiveTo) : Math.max(Date.parse(now), fromMs + DAY_MS);
      const job = this.enqueueAccountingRecalcJob({
        activePrincipal,
        granularity: 'ALL',
        windowStart: effectiveFrom,
        windowEnd: new Date(windowEndMs).toISOString(),
        reason: typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim() : `新增电表倍率版本 CT=${ctRatio} PT=${ptRatio}`,
        source: 'RATIO_CHANGE',
        now,
      });
      return { status: 201, body: { ...created, recalcJobId: job.id } };
    }

    if (retireMatch && method === 'POST') {
      const denied = this.requireBillingAccountingWrite(path, csrfToken, activePrincipal);
      if (denied) return denied;
      const versionId = decodeURIComponent(retireMatch[2]!);
      const target = this.meterRatioVersions.find((item) => item.id === versionId);
      if (!target) {
        return this.accountingProblem(path, 404, 'RESOURCE_NOT_FOUND', 'Resource not found', 'Meter ratio version not found.');
      }
      const rawEffectiveTo = typeof body?.effectiveTo === 'string' ? body.effectiveTo.trim() : '';
      const toMs = Date.parse(rawEffectiveTo);
      const fromMs = Date.parse(String(target.effectiveFrom));
      if (!rawEffectiveTo || !Number.isFinite(toMs) || toMs <= fromMs) {
        return this.accountingProblem(path, 400, 'REGISTRY_MUTATION_INVALID', 'Invalid effectiveTo', 'effectiveTo must be a valid timestamp strictly after effectiveFrom.');
      }
      const effectiveTo = new Date(toMs).toISOString();
      const overlaps = this.meterRatioVersions.some((other) =>
        other.id !== target.id
        && other.status === 'RELEASED'
        && other.pointId === target.pointId
        && intervalsOverlap(String(target.effectiveFrom), effectiveTo, String(other.effectiveFrom), other.effectiveTo ?? null));
      if (overlaps) {
        return this.accountingProblem(
          path,
          409,
          'METER_RATIO_OVERLAP',
          'Meter ratio version overlaps',
          'The requested effective window overlaps an existing meter ratio version.',
        );
      }

      target.effectiveTo = effectiveTo;
      target.status = 'RELEASED';
      target.revision = Number(target.revision) + 1;
      target.updatedAt = now;

      const reason = typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim() : '终止电表倍率版本生效时间';
      const job = this.enqueueAccountingRecalcJob({
        activePrincipal,
        granularity: 'ALL',
        windowStart: String(target.effectiveFrom),
        windowEnd: effectiveTo,
        reason,
        source: 'RATIO_CHANGE',
        now,
      });
      return { body: { ...target, recalcJobId: job.id } };
    }

    return undefined;
  }

  private accountingCounterAuditEndpoint(
    method: string,
    path: string,
    query: URLSearchParams,
  ): { status?: number; body: unknown } | undefined {
    const match = path.match(/^\/api\/v1\/sites\/([^/]+)\/accounting\/counter-audit$/);
    if (!match || method !== 'GET') return undefined;
    const siteId = decodeURIComponent(match[1]!);
    if (siteId !== SITE_ID) {
      return this.accountingProblem(path, 404, 'RESOURCE_NOT_FOUND', 'Resource not found', 'Site not found.');
    }

    const activePrincipal = this.principalOverride ?? principal;
    const capabilities: string[] = activePrincipal.authorization?.capabilities ?? [];
    if (!capabilities.includes('site.read')) {
      return this.accountingProblem(path, 403, 'FORBIDDEN', 'Forbidden', 'site.read is required.');
    }

    const rawFrom = query.get('from')?.trim();
    const rawTo = query.get('to')?.trim();
    const fromMs = rawFrom ? Date.parse(rawFrom) : null;
    const toMs = rawTo ? Date.parse(rawTo) : null;
    if ((rawFrom && !Number.isFinite(fromMs)) || (rawTo && !Number.isFinite(toMs))) {
      return this.accountingProblem(path, 400, 'REGISTRY_QUERY_INVALID', 'Invalid window', 'from and to must be valid ISO timestamps.');
    }
    const rawLimit = query.get('limit');
    let limit = 200;
    if (rawLimit !== null && rawLimit !== '') {
      if (!/^\d+$/.test(rawLimit)) {
        return this.accountingProblem(path, 400, 'REGISTRY_QUERY_INVALID', 'Invalid limit', 'limit must be a positive integer.');
      }
      limit = Number(rawLimit);
      if (limit < 1 || limit > 1000) {
        return this.accountingProblem(path, 400, 'REGISTRY_QUERY_INVALID', 'Invalid limit', 'limit must be between 1 and 1000.');
      }
    }

    const deviceId = query.get('deviceId')?.trim();
    const pointId = query.get('pointId')?.trim();
    const anomaliesOnly = query.get('anomaliesOnly') !== 'false';

    const byTarget = this.counterAuditSamples.filter((sample) =>
      (!deviceId || sample.deviceId === deviceId) && (!pointId || sample.pointId === pointId));

    let scopedSamples = byTarget;
    const responseFrom = rawFrom && Number.isFinite(fromMs) ? new Date(fromMs!).toISOString() : '2026-10-09T16:00:00.000Z';
    const responseTo = rawTo && Number.isFinite(toMs) ? new Date(toMs!).toISOString() : '2026-10-10T16:00:00.000Z';
    if (fromMs !== null || toMs !== null) {
      const inRange = (sample: Json) => {
        const endMs = Date.parse(String(sample.periodEnd));
        return (fromMs === null || endMs >= fromMs) && (toMs === null || endMs < toMs);
      };
      const directMatches = byTarget.filter(inRange);
      if (directMatches.length > 0 || this.counterAuditStrictWindow || byTarget.length === 0) {
        scopedSamples = directMatches;
      } else if (fromMs !== null && toMs !== null && toMs <= fromMs) {
        scopedSamples = [];
      } else {
        const anchorEndMs = toMs ?? (fromMs! + DAY_MS);
        const anchorStartMs = fromMs ?? (anchorEndMs - DAY_MS);
        const spanMs = Math.max(1, anchorEndMs - anchorStartMs);
        scopedSamples = byTarget.map((sample, index) => {
          const offsetMs = Math.floor((spanMs * (byTarget.length - index)) / (byTarget.length + 1));
          const endMs = anchorStartMs + offsetMs;
          const prevDeltaMs = Math.max(
            60_000,
            Date.parse(String(sample.periodEnd)) - Date.parse(String(sample.periodStart)),
          );
          return {
            ...sample,
            periodStart: new Date(endMs - Math.min(prevDeltaMs, Math.max(1, offsetMs - 1))).toISOString(),
            periodEnd: new Date(endMs).toISOString(),
          };
        });
      }
    }

    const summary = {
      totalSamples: scopedSamples.length,
      anomalyCount: 0,
      zeroDropCount: 0,
      spikeCount: 0,
      resetCount: 0,
      rolloverCount: 0,
      invalidDecreaseCount: 0,
    };
    for (const sample of scopedSamples) {
      switch (sample.transitionType) {
        case 'INVALID_ZERO_DROP':
          summary.anomalyCount += 1;
          summary.zeroDropCount += 1;
          break;
        case 'INVALID_SPIKE':
          summary.anomalyCount += 1;
          summary.spikeCount += 1;
          break;
        case 'RESET':
        case 'METER_REPLACEMENT':
          summary.anomalyCount += 1;
          summary.resetCount += 1;
          break;
        case 'ROLLOVER':
          summary.anomalyCount += 1;
          summary.rolloverCount += 1;
          break;
        case 'INVALID_DECREASE':
        case 'INVALID':
          summary.anomalyCount += 1;
          summary.invalidDecreaseCount += 1;
          break;
        default:
          break;
      }
    }

    const filteredItems = (anomaliesOnly
      ? scopedSamples.filter((sample) =>
        sample.transitionType !== 'INCREASE'
        && sample.transitionType !== 'UNCHANGED'
        && sample.transitionType !== 'INITIAL')
      : scopedSamples)
      .sort((left, right) => Date.parse(String(right.periodEnd)) - Date.parse(String(left.periodEnd)));
    const items = filteredItems.slice(0, limit);

    return {
      body: {
        siteId: SITE_ID,
        from: responseFrom,
        to: responseTo,
        summary,
        items,
        truncated: filteredItems.length > limit,
      },
    };
  }

  // The M&V owner's ledger: implementing fits the recorded baseline over the fourteen days before the
  // implementation time; measures report at once only on different machines' sub-meters.
  private savings(method: string, path: string, query: URLSearchParams, body: Json | null, now: string): { status?: number; body: unknown } | undefined {
    const base = `/api/v1/sites/${SITE_ID}/savings`;
    const refuse = (status: number, code: string) => ({ status, body: { type: 'about:blank', title: 'Savings request refused', status, detail: code, instance: path, code, traceId: '0'.repeat(32), retryable: false } });
    if (method === 'GET' && path === `${base}/measures`) return { body: { items: this.measures.map(({ days: _days, ...measure }) => measure) } };
    if (method === 'GET' && path === `${base}/summary`) {
      const from = query.get('from')!;
      const to = query.get('to')!;
      const days = this.measures.flatMap((measure) => measure.days).filter((day: Json) => day.day >= from && day.day <= to);
      return { body: { from, to, totals: totalsOf(days) } };
    }
    if (method === 'GET' && path === `${base}/demand-months`) {
      return { body: { months: this.demandMonths } };
    }
    if (method === 'POST' && path === `${base}/measures`) {
      if (body?.evidenceCommandId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(body.evidenceCommandId)) {
        return refuse(400, 'SAVINGS_REQUEST_INVALID');
      }
      if (body?.evidenceCommandId && this.measures.some((other) => other.evidenceCommandId === body.evidenceCommandId)) return refuse(409, 'SAVINGS_COMMAND_CITED');
      const measure = {
        id: `01a12ef8-0000-7000-8000-${String(this.measures.length + 1).padStart(12, '0')}`, siteId: SITE_ID, name: body?.name, kind: body?.kind,
        description: body?.description ?? '', evidence: body?.evidence ?? '', evidenceCommandId: body?.evidenceCommandId ?? null,
        boundaryDeviceId: body?.boundaryDeviceId ?? null, status: 'PLANNED', plannedAt: body?.plannedAt, implementedAt: null, endedAt: null,
        investmentCny: body?.investmentCny ?? null, expectedAnnualKWh: body?.expectedAnnualKWh ?? null, baseline: null, totals: totalsOf([]), days: [],
        createdAt: now, updatedAt: now,
      };
      this.measures.unshift(measure);
      return { status: 201, body: measure };
    }
    const match = path.match(new RegExp(`^${base}/measures/([^/]+)(?:/(implement|refit|end))?$`));
    const measure = match ? this.measures.find((candidate) => candidate.id === match[1]) : undefined;
    if (!match) return undefined;
    if (!measure) return refuse(404, 'RESOURCE_NOT_FOUND');
    if (method === 'GET' && !match[2]) return { body: measure };
    if (method !== 'POST') return undefined;
    if (match[2] === 'implement') {
      if (measure.status !== 'PLANNED') return refuse(409, 'SAVINGS_MEASURE_STATE_CONFLICT');
      const sharesBoundary = (other: Json) => other.boundaryDeviceId === null || measure.boundaryDeviceId === null || other.boundaryDeviceId === measure.boundaryDeviceId;
      if (this.measures.some((other) => other.status === 'IMPLEMENTED' && sharesBoundary(other))) return refuse(409, 'SAVINGS_REPORTING_OVERLAP');
      const recorded = this.savingsBaselineOverride ?? fixture<Json>('savings-measure.json').baseline;
      Object.assign(measure, {
        status: 'IMPLEMENTED', implementedAt: body?.implementedAt, updatedAt: now,
        baseline: { ...recorded, from: new Date(Date.parse(body?.implementedAt) - 14 * DAY_MS).toISOString(), to: body?.implementedAt },
      });
    } else if (match[2] === 'end') {
      if (measure.status !== 'IMPLEMENTED') return refuse(409, 'SAVINGS_MEASURE_STATE_CONFLICT');
      Object.assign(measure, { status: 'ENDED', endedAt: body?.endedAt, updatedAt: now });
    } else {
      if (measure.days.length > 0) return refuse(409, 'SAVINGS_BASELINE_LOCKED');
      if (measure.status !== 'IMPLEMENTED' || measure.baseline?.trusted) return refuse(409, 'SAVINGS_MEASURE_STATE_CONFLICT');
      if (!this.savingsBaselineOverride) return undefined;
      Object.assign(measure, {
        updatedAt: now,
        baseline: { ...this.savingsBaselineOverride, from: body?.from, to: body?.to },
      });
    }
    return { body: measure };
  }

  private userAdminSequence = 100;
  private nextUserAdminId(kind: string): string {
    this.userAdminSequence += 1;
    return `018f3e00-${kind}-7000-8000-${String(this.userAdminSequence).padStart(12, '0')}`;
  }

  // The Gateway's user administration as the identity directory and IAM decide it.
  private userAdmin(method: string, path: string, body: Json | null, csrfToken?: string): { status?: number; body: unknown } | undefined {
    if (!path.startsWith('/api/v1/iam/members') && path !== '/api/v1/me/password' && path !== '/api/v1/iam/tenant/default-site') return undefined;
    const refuse = (status: number, code: string) => ({ status, body: { type: 'about:blank', title: 'User administration refused', status, detail: code, instance: path, code, traceId: '0'.repeat(32), retryable: false } });
    if (method === 'PUT' && path === '/api/v1/iam/tenant/default-site') {
      const activePrincipal = this.principalOverride ?? principal;
      const expectedCsrf = activePrincipal.session?.csrfToken ?? principal.session.csrfToken;
      if (!csrfToken || csrfToken !== expectedCsrf) {
        return refuse(403, 'CSRF_TOKEN_INVALID');
      }
      const caps = new Set<string>(activePrincipal.authorization?.capabilities ?? []);
      if (!caps.has('iam.admin')) {
        return refuse(403, 'IAM_ADMIN_FORBIDDEN');
      }
      const rawSiteId = body?.siteId;
      if (rawSiteId === null) {
        const { defaultSiteId: _ignored, ...restContext } = activePrincipal.context ?? {};
        this.principalOverride = { ...activePrincipal, context: restContext };
        return { status: 200, body: this.principalOverride };
      }
      if (typeof rawSiteId === 'string') {
        const site = this.sites.find((item) => item.id === rawSiteId);
        if (!site) return refuse(404, 'IAM_ADMIN_RESOURCE_NOT_FOUND');
        if (site.status !== 'ACTIVE') return refuse(400, 'IAM_ADMIN_REQUEST_REJECTED');
        this.principalOverride = {
          ...activePrincipal,
          context: { ...activePrincipal.context, defaultSiteId: site.id },
        };
        return { status: 200, body: this.principalOverride };
      }
      return refuse(400, 'USER_ADMIN_REQUEST_INVALID');
    }
    const password = (value: string) => (value.length < 8 ? 'PASSWORD_TOO_SHORT' : ['password1', '12345678'].includes(value.toLowerCase()) ? 'PASSWORD_TOO_COMMON' : null);
    if (method === 'GET' && path === '/api/v1/iam/members') {
      return { body: { roles: [
        { roleKey: 'viewer', tenantScoped: false },
        { roleKey: 'operator', tenantScoped: false },
        { roleKey: 'site-manager', tenantScoped: false },
        { roleKey: 'admin', tenantScoped: true },
      ], members: this.members } };
    }
    if (method === 'POST' && path === '/api/v1/me/password') {
      if (body!.currentPassword !== 'current-secret') return refuse(400, 'CURRENT_PASSWORD_INVALID');
      return password(body!.newPassword) ? refuse(400, password(body!.newPassword)!) : { status: 204, body: undefined };
    }
    if (method === 'POST' && path === '/api/v1/iam/members') {
      if (this.members.some((member) => member.username === body!.username)) return refuse(409, 'USERNAME_TAKEN');
      if (password(body!.password)) return refuse(400, password(body!.password)!);
      const principalId = this.nextUserAdminId('2000');
      this.members.push({
        principalId, username: body!.username, displayName: body!.displayName, email: body!.email, enabled: true, locked: false, mfaEnabled: false, self: false,
        assignments: body!.assignments.map((assignment: Json) => ({ bindingId: this.nextUserAdminId('2200'), ...assignment })),
      });
      return { status: 201, body: { principalId } };
    }
    const match = path.match(/^\/api\/v1\/iam\/members\/([^/]+)\/(password|status|profile|assignments)(?:\/([^/]+)\/revoke)?$/);
    const member = match ? this.members.find((candidate) => candidate.principalId === match[1]) : undefined;
    if (method !== 'POST' || !match) return undefined;
    if (!member) return refuse(404, 'RESOURCE_NOT_FOUND');
    if (match[2] === 'password') return password(body!.password) ? refuse(400, password(body!.password)!) : { status: 204, body: undefined };
    if (match[2] === 'status') {
      if (member.self && !body!.enabled) return refuse(409, 'IAM_ADMIN_SELF_LOCKOUT');
      member.enabled = body!.enabled;
      return { status: 204, body: undefined };
    }
    if (match[2] === 'profile') { Object.assign(member, { displayName: body!.displayName, email: body!.email }); return { status: 204, body: undefined }; }
    if (match[3]) {
      const assignment = member.assignments.find((candidate: Json) => candidate.bindingId === match[3]);
      if (!assignment) return refuse(404, 'RESOURCE_NOT_FOUND');
      if (member.self && assignment.roleKey === 'admin') return refuse(409, 'IAM_ADMIN_SELF_LOCKOUT');
      member.assignments = member.assignments.filter((candidate: Json) => candidate !== assignment);
      return { status: 204, body: undefined };
    }
    if (body!.roleKey === 'admin' && body!.siteId) return refuse(400, 'USER_ADMIN_REQUEST_INVALID');
    if (body?.validTo !== undefined) {
      if (typeof body.validTo !== 'string' || !Number.isFinite(Date.parse(body.validTo)) || Date.parse(body.validTo) <= Date.now()) {
        return {
          status: 400,
          body: {
            type: 'about:blank',
            title: 'Invalid role assignment request',
            status: 400,
            detail: 'validTo must be a future RFC3339 timestamp.',
            instance: path,
            code: 'USER_ADMIN_REQUEST_INVALID',
            traceId: '0'.repeat(32),
            retryable: false,
          },
        };
      }
    }
    member.assignments.push({
      bindingId: this.nextUserAdminId('2200'),
      roleKey: body!.roleKey,
      ...(body!.siteId ? { siteId: body!.siteId } : {}),
      ...(body?.validTo ? { validTo: body.validTo } : {}),
    });
    return { status: 204, body: undefined };
  }

  private nextUuidV7(segment = '9100'): string {
    this.p1Seq += 1;
    return `01910000-${segment}-7000-8000-${String(this.p1Seq).padStart(12, '0')}`;
  }

  setGatewayOffline(gatewayId: string, offline: boolean) {
    if (offline) {
      this.offlineGateways.add(gatewayId);
    } else {
      this.offlineGateways.delete(gatewayId);
    }
  }

  setGatewayShadowState(gatewayId: string, shadow: Json) {
    this.configShadows.set(gatewayId, shadow);
  }

  reportGatewayShadow(gatewayId: string, reportedInput: Json, now = new Date().toISOString()) {
    const shadow = this.getOrInitConfigShadow(gatewayId);
    const desired = shadow.desired as Json | undefined;
    const reported: Json = {
      reportedRevision: Number(reportedInput.reportedRevision ?? 0),
      appliedStatus: reportedInput.appliedStatus ?? 'APPLIED',
      pointMappings: reportedInput.pointMappings ?? [],
      samplingPolicies: reportedInput.samplingPolicies ?? [],
      concentratorConfigs: reportedInput.concentratorConfigs ?? {},
      ...(reportedInput.driverConfigs !== undefined ? { driverConfigs: reportedInput.driverConfigs } : {}),
      ...(Object.prototype.hasOwnProperty.call(reportedInput, 'autonomyPolicy')
        ? { autonomyPolicy: reportedInput.autonomyPolicy }
        : {}),
      driftDetails: Array.isArray(reportedInput.driftDetails) ? reportedInput.driftDetails : [],
      ...(reportedInput.errorMessage !== undefined ? { errorMessage: reportedInput.errorMessage } : {}),
      reportedAt: reportedInput.reportedAt ?? now,
      updatedAt: now,
    };

    const drift: Json[] = [];
    const desiredRev = Number(desired?.desiredRevision ?? 0);
    if (!desired || reported.reportedRevision >= desiredRev) {
      const dDrivers = new Map<string, Json>(
        (Array.isArray(desired?.driverConfigs) ? desired.driverConfigs : []).map((d: Json) => [d.deviceKey, d]),
      );
      const rDrivers = new Map<string, Json>(
        (Array.isArray(reported.driverConfigs) ? reported.driverConfigs : []).map((d: Json) => [d.deviceKey, d]),
      );
      for (const [key, dVal] of dDrivers) {
        const rVal = rDrivers.get(key);
        if (!rVal) {
          drift.push({ section: 'DRIVER_CONFIGS', target: key, reason: 'MISSING_ON_EDGE', detail: `协议驱动 ${key} 在网关端缺失` });
        } else if (!areCanonicalDriverConfigsEqual(dVal, rVal)) {
          drift.push({
            section: 'DRIVER_CONFIGS',
            target: key,
            reason: 'VALUE_MISMATCH',
            detail:
              dVal.driverType === 'BACNET_IP' || dVal.driverType === 'OPC_UA'
                ? `协议驱动 ${key} 采集点位或协议参数与平台不一致`
                : `协议驱动 ${key} 寄存器或地址配置与平台不一致`,
          });
        }
      }
      for (const [key] of rDrivers) {
        if (!dDrivers.has(key)) {
          drift.push({ section: 'DRIVER_CONFIGS', target: key, reason: 'UNEXPECTED_ON_EDGE', detail: `网关端存在未登记的协议驱动 ${key}` });
        }
      }

      const dAuto = desired?.autonomyPolicy ?? null;
      const rAuto = reported.autonomyPolicy ?? null;
      if (dAuto !== null && rAuto === null) {
        drift.push({ section: 'AUTONOMY_POLICY', target: 'autonomyPolicy', reason: 'MISSING_ON_EDGE', detail: '网关端尚未加载断网自治策略' });
      } else if (dAuto === null && rAuto !== null) {
        drift.push({ section: 'AUTONOMY_POLICY', target: 'autonomyPolicy', reason: 'UNEXPECTED_ON_EDGE', detail: '网关端存在平台已清除的断网自治策略' });
      } else if (dAuto !== null && rAuto !== null && !areAutonomyPoliciesEqual(dAuto, rAuto)) {
        drift.push({ section: 'AUTONOMY_POLICY', target: 'autonomyPolicy', reason: 'VALUE_MISMATCH', detail: '网关端断网自治参数与平台不一致' });
      }

      for (const item of reported.driftDetails as Json[]) {
        drift.push(item);
      }
    }

    let syncStatus = 'UNCONFIGURED';
    if (desired && reported.reportedRevision < desiredRev) {
      syncStatus = 'PENDING_SYNC';
    } else if (desired && reported.reportedRevision === desiredRev && reported.appliedStatus === 'APPLIED' && drift.length === 0) {
      syncStatus = 'SYNCED';
    } else if (reported.appliedStatus !== 'APPLIED' || drift.length > 0 || (desired && reported.reportedRevision !== desiredRev)) {
      syncStatus = 'DRIFTED';
    }

    const updated: Json = {
      ...shadow,
      syncStatus,
      reported,
      drift,
    };
    this.configShadows.set(gatewayId, updated);
    return updated;
  }

  setDeviceTags(deviceId: string, tags: Record<string, string>) {
    this.assetModel.devices = (this.assetModel.devices as Json[]).map((device) =>
      device.id === deviceId ? { ...device, tags } : device,
    );
  }

  setAssetTags(assetId: string, tags: Record<string, string>) {
    this.assetModel.assets = (this.assetModel.assets as Json[]).map((asset) =>
      asset.id === assetId ? { ...asset, tags } : asset,
    );
  }

  addCrossSiteSample(site: Json, asset?: Json, device?: Json) {
    if (!this.sites.some((item) => item.id === site.id)) {
      this.sites = [...this.sites, site];
    }
    if (asset) this.extraCrossSiteAssets.push(asset);
    if (device) this.extraCrossSiteDevices.push(device);
  }

  /** Seeds a verified bivariate wet-bulb savings measure with daily weather/load/AI condition anchors. */
  seedBivariateSavingsMeasure(overrides: Partial<Json> = {}): Json {
    const base = fixture<Json>('savings-measure-verified.json');
    const anchorsByDay: readonly Json[] = [
      { meanWetBulbC: 24.1, meanDryBulbC: 28.9, meanLoadRatio: 0.68, aiClosedLoopShare: 0.67 },
      { meanWetBulbC: 24.6, meanDryBulbC: 29.4, meanLoadRatio: 0.71, aiClosedLoopShare: 0.75 },
      { meanWetBulbC: 23.8, meanDryBulbC: 28.2, meanLoadRatio: 0.64, aiClosedLoopShare: 0.83 },
      { meanWetBulbC: 25.0, meanDryBulbC: 30.1, meanLoadRatio: 0.76, aiClosedLoopShare: 0.79 },
      { meanWetBulbC: 24.3, meanDryBulbC: 29.0, meanLoadRatio: 0.69, aiClosedLoopShare: 0.88 },
      { meanWetBulbC: 23.5, meanDryBulbC: 27.9, meanLoadRatio: 0.62, aiClosedLoopShare: 0.92 },
    ];
    const days = (overrides.days as Json[] | undefined) ?? (base.days as Json[]).map((day, idx) => ({
      ...day,
      ...(anchorsByDay[idx % anchorsByDay.length] ?? {}),
    }));
    const baseline = overrides.baseline ?? {
      ...base.baseline,
      model: {
        ...base.baseline.model,
        modelKind: 'BIVARIATE_COOLING_WET_BULB',
        interceptKWh: 42.5,
        slope: 0.162,
        wetBulbSlope: 4.85,
        rSquared: 0.942,
        meanWetBulbC: 23.4,
        cvRmse: 0.048,
        nmbe: 0.002,
      },
    };
    const seeded: Json = {
      ...base,
      ...overrides,
      baseline,
      days,
      totals: overrides.totals ?? totalsOf(days),
    };
    this.measures.unshift(seeded);
    return seeded;
  }

  /** Seeds a closed-month report snapshot enriched with P2 layered efficiency, meter balance, and condition anchors. */
  seedP2ReportSnapshot(month = '2026-09', reportOverrides: Partial<Json> = {}): Json {
    const base = fixture<Json>('report-snapshot-2026-09.json');
    const report: Json = {
      ...base.report,
      month,
      layeredEfficiency: {
        plantCOP: 4.18,
        chillerCOP: 5.62,
        chilledPumpWTF: 32.4,
        coolingPumpWTF: 28.9,
        towerPowerShare: 0.084,
      },
      meterBalance: {
        siteKWh: base.report.electricityKWh,
        submeterSumKWh: 71842.15,
        diffKWh: Number((base.report.electricityKWh - 71842.15).toFixed(6)),
        imbalanceRatio: Number(((base.report.electricityKWh - 71842.15) / base.report.electricityKWh).toFixed(6)),
        status: 'BALANCED',
      },
      conditionAnchors: {
        meanWetBulbC: 23.6,
        meanDryBulbC: 28.4,
        meanLoadRatio: 0.64,
        aiClosedLoopShare: 0.72,
      },
      ...reportOverrides,
    };
    const stored: Json = {
      ...base,
      month,
      report,
    };
    this.reportSnapshots = [...this.reportSnapshots.filter((entry) => entry.month !== month), stored];
    return stored;
  }

  private getOrInitConfigShadow(gatewayId: string): Json {
    const existing = this.configShadows.get(gatewayId);
    if (existing) return existing;
    const initial: Json = {
      tenantId: this.assetModel.tenantId,
      gatewayId,
      syncStatus: 'UNCONFIGURED',
      drift: [],
    };
    this.configShadows.set(gatewayId, initial);
    return initial;
  }

  // The page names each request by its position in the batch, so recorded items answer by Device.
  private snapshotBatch(body: Json): Json {
    const items = body.requests.map((request: Json) => {
      const recorded = this.snapshots.items.find((item: Json) => item.deviceId === request.deviceId);
      if (!recorded) {
        const snapNow = new Date().toISOString();
        const values = (Array.isArray(request.keys) ? request.keys : []).map((key: string) => ({
          key,
          state: 'MISSING',
          freshness: 'MISSING',
          missingReason: 'NEVER_OBSERVED',
          policyRevision: 1,
        }));
        return {
          requestId: request.requestId,
          deviceId: request.deviceId,
          status: 'OK',
          snapshot: {
            schemaVersion: 1,
            deviceId: request.deviceId,
            tenantId: this.assetModel.tenantId,
            siteId: SITE_ID,
            businessRevision: 1,
            evaluatedAt: snapNow,
            evaluationAvailability: 'AVAILABLE',
            availabilityReasons: [],
            presence: {
              applicability: 'APPLICABLE',
              currentState: 'UNKNOWN',
              policyRevision: 1,
            },
            telemetryReadiness: 'MISSING',
            displayState: 'UNKNOWN',
            values,
          },
        };
      }
      if (recorded.status === 'OK' && Array.isArray(request.keys) && Array.isArray(recorded.snapshot?.values)) {
        const byKey = new Map<string, Json>(
          recorded.snapshot.values.map((entry: Json) => [entry.key, entry] as const),
        );
        const values = request.keys.map((key: string) => byKey.get(key) ?? {
          key,
          state: 'MISSING',
          freshness: 'MISSING',
          missingReason: 'NEVER_OBSERVED',
          policyRevision: 1,
        });
        return { ...recorded, requestId: request.requestId, snapshot: { ...recorded.snapshot, values } };
      }
      return { ...recorded, requestId: request.requestId };
    });
    return { ...this.snapshots, items };
  }

  private respond(method: string, path: string, query: URLSearchParams, body: Json | null, csrfToken?: string): { status?: number; body: unknown } | undefined {
    const now = new Date().toISOString();
    if (method === 'GET' && path === '/api/v1/principal') return { body: this.principalOverride ?? principal };
    if (method === 'POST' && path === '/api/v1/auth/session/tenant') {
      const activePrincipal = this.principalOverride ?? principal;
      const expectedCsrf = activePrincipal.session?.csrfToken ?? principal.session.csrfToken;
      if (csrfToken !== expectedCsrf) {
        return {
          status: 403,
          body: {
            type: 'about:blank',
            title: 'CSRF validation failed',
            status: 403,
            detail: 'CSRF token mismatch.',
            instance: path,
            code: 'CSRF_TOKEN_INVALID',
            traceId: '0'.repeat(32),
            retryable: false,
          },
        };
      }
      const targetTenantId = typeof body?.tenantId === 'string' ? body.tenantId : '';
      this.tenantSwitchRequests.push(targetTenantId);
      const available = Array.isArray(activePrincipal.availableTenants) ? activePrincipal.availableTenants : [];
      const targetTenant = available.find((item: Json) => item.tenantId === targetTenantId);
      if (!targetTenant) {
        return {
          status: 403,
          body: {
            type: 'about:blank',
            title: 'Tenant switch forbidden',
            status: 403,
            detail: 'Principal does not hold an active membership for target tenant.',
            instance: path,
            code: 'TENANT_SWITCH_FORBIDDEN',
            traceId: '0'.repeat(32),
            retryable: false,
          },
        };
      }
      const customPrincipal = this.tenantPrincipals.get(targetTenantId);
      const nextPrincipal = customPrincipal
        ? { ...customPrincipal, availableTenants: available }
        : { ...activePrincipal, context: { ...activePrincipal.context, tenantId: targetTenantId } };
      this.principalOverride = nextPrincipal;
      const nextSites = this.tenantSites.get(targetTenantId);
      if (nextSites) this.sites = [...nextSites];
      return { body: nextPrincipal };
    }
    if (method === 'GET' && path === '/api/v1/platform/status') return { body: fixture('platform-status.json') };
    if (method === 'POST' && path === '/api/v1/audit/search') {
      const activePrincipal = this.principalOverride ?? principal;
      const canReadAudit = Boolean(activePrincipal.authorization?.capabilities?.includes('audit.read'));
      if (this.auditDenied || !canReadAudit) {
        return {
          status: 403,
          body: { type: 'about:blank', title: 'Forbidden', status: 403, detail: 'Audit search access is forbidden.', instance: path, code: 'FORBIDDEN', traceId: '0'.repeat(32), retryable: false },
        };
      }
      const limit = typeof body?.limit === 'number' && Number.isFinite(body.limit)
        ? Math.max(1, Math.min(100, body.limit))
        : 100;
      const categorySet = typeof body?.category === 'string' && body.category
        ? new Set(body.category === 'control-schedule' ? ['control-lock', 'operating-schedule'] : [body.category])
        : null;
      const items = this.auditRecords
        .filter((record) =>
          (!body?.actor || record.actor === body.actor)
          && (!body?.action || record.action === body.action)
          && (!body?.resourceType || record.resourceType === body.resourceType)
          && (!categorySet || (typeof record.resourceType === 'string' && categorySet.has(record.resourceType)))
          && (!body?.resourceId || record.resourceId === body.resourceId)
          && (!body?.outcome || record.outcome === body.outcome)
          && (!body?.from || Date.parse(String(record.occurredAt ?? '')) >= Date.parse(String(body.from)))
          && (!body?.to || Date.parse(String(record.occurredAt ?? '')) <= Date.parse(String(body.to))))
        .sort((left, right) => Number(right.ledgerSequence ?? 0) - Number(left.ledgerSequence ?? 0))
        .slice(0, limit);
      return { body: { items } };
    }
    const userAdmin = this.userAdmin(method, path, body, csrfToken);
    if (userAdmin) return userAdmin;
    if (method === 'GET' && path === '/api/v1/sites') return { body: { items: this.sites, hasMore: false, nextCursor: null } };
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}`) return { body: this.sites.find((item) => item.id === SITE_ID) ?? this.sites[0] };
    const registryP1Reply = this.registryP1(method, path, query, body, csrfToken, now);
    if (registryP1Reply) return registryP1Reply;
    const shadowReply = this.gatewayConfigShadow(method, path, body, csrfToken, now);
    if (shadowReply) return shadowReply;
    const gatewayCredentialReply = this.gatewayCredentials(method, path, body, csrfToken, now);
    if (gatewayCredentialReply) return gatewayCredentialReply;
    const gatewayDiagnosticsReply = this.gatewayDiagnostics(method, path, query, body, csrfToken, now);
    const gatewayWaveformReply = this.gatewayWaveformAndRemoteDiagnostics(method, path, query, body, csrfToken, now);
    if (gatewayWaveformReply) return gatewayWaveformReply;
    if (gatewayDiagnosticsReply) return gatewayDiagnosticsReply;
    const concentratorReply = this.concentrators(method, path, body, csrfToken, now);
    if (concentratorReply) return concentratorReply;
    const otaReply = this.otaRoutes(method, path, query, body, csrfToken, now);
    if (otaReply) return otaReply;
    const assetModelMatch = method === 'GET' ? path.match(/^\/api\/v1\/sites\/([^/]+)\/asset-model$/) : null;
    if (assetModelMatch) {
      const targetSiteId = decodeURIComponent(assetModelMatch[1]!);
      if (targetSiteId === SITE_ID) return { body: this.assetModel };
      if (this.sites.some((item) => item.id === targetSiteId)) {
        const siteAssets = this.extraCrossSiteAssets.filter((item) => item.siteId === targetSiteId);
        const siteDevices = this.extraCrossSiteDevices.filter((item) => item.siteId === targetSiteId);
        return {
          body: {
            schemaVersion: 2,
            tenantId: this.assetModel.tenantId,
            siteId: targetSiteId,
            spaces: [],
            assets: siteAssets,
            devices: siteDevices,
            sensors: [],
            telemetryPoints: [],
            relationships: [],
            counts: {
              spaces: 0,
              assets: siteAssets.length,
              deviceEndpoints: siteDevices.length,
              physicalSensors: 0,
              points: 0,
            },
          },
        };
      }
      return { status: 404, body: { type: 'about:blank', title: 'Resource not found', status: 404, detail: 'Site not found.', instance: path, code: 'RESOURCE_NOT_FOUND', traceId: '0'.repeat(32), retryable: false } };
    }
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/data-gaps`) return { body: { items: this.dataGaps } };
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/tariff`) {
      return this.tariff ? { body: this.tariff } : {
        status: 404,
        body: { type: 'about:blank', title: 'Resource not found', status: 404, detail: 'The requested Registry resource was not found.', instance: path, code: 'RESOURCE_NOT_FOUND', traceId: '0'.repeat(32), retryable: false },
      };
    }
    if (method === 'POST' && path === '/api/v1/telemetry/observation-snapshots:batchGet') return { body: this.snapshotBatch(body!) };
    if (method === 'POST' && path === '/api/v1/telemetry/device-series:aggregate') {
      const custom = this.aggregateHandler?.(body!);
      if (custom) return custom;
      if (body?.granularity === 'MINUTE' || body?.granularity === 'FIVE_MINUTE') {
        return { body: synthesizeTrendAggregate(this.assetModel, this.snapshots, body) };
      }
      if (body?.granularity === 'QUARTER_HOUR' && body.keys.length === 1 && body.keys[0] === 'active_power') {
        return { body: replayDemand(fixture<Json>('demand-quarter-hours.json'), body) };
      }
      if (body?.granularity === 'QUARTER_HOUR') {
        const demand = replayDemand(fixture<Json>('demand-quarter-hours.json'), body);
        return demand.buckets.length > 0
          ? { body: demand }
          : { body: synthesizeTrendAggregate(this.assetModel, this.snapshots, body) };
      }
      if (body?.granularity === 'DAY' && body.keys[0] === 'ambient_dry_bulb_temperature') {
        if (this.outdoorFailing) return { status: 503, body: { type: 'about:blank', title: 'Telemetry history unavailable', status: 503, detail: 'Telemetry Query Service is unavailable.', instance: path, code: 'TELEMETRY_HISTORY_UNAVAILABLE', traceId: '0'.repeat(32), retryable: true } };
        return { body: replayOutdoorDays(fixture<Json>('outdoor-days.json'), body) };
      }
      if (body?.granularity === 'HOUR' && body.keys.length === 1 && body.keys[0] === 'power') return { body: replayMachineHours(fixture<Json>('device-hours.json'), body) };
      if (body?.granularity === 'HOUR') {
        const history = replayDeviceHistory(fixture<Json>('history.json'), body);
        const requestedKeys = new Set<string>(body?.keys ?? []);
        const historyCoversAllKeys =
          requestedKeys.size > 0 &&
          Array.from(requestedKeys).every((key) => history.buckets.some((b: Json) => b.telemetryKey === key));
        if (historyCoversAllKeys) return { body: history };
      }
      return { body: synthesizeTrendAggregate(this.assetModel, this.snapshots, body!) };
    }
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/fdd/findings`) return { body: { items: this.findings } };
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/fdd/rules/low-delta-t`) {
      return this.fddRule ? { body: this.fddRule } : { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND', title: 'Resource not found' } };
    }
    if (method === 'POST' && path === `/api/v1/sites/${SITE_ID}/fdd/evaluate/low-delta-t`) return { status: 201, body: this.evaluateLowDeltaT(body!, now) };
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/commissioning/latest`) {
      return { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND', title: 'Resource not found' } };
    }
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/optimization/recommendations/latest`) {
      return this.optimization ? { body: this.optimization } : { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND', title: 'Resource not found' } };
    }
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/optimization/preparations/latest`) {
      const defaults = {
        trigger: null,
        status: 'NOT_SCHEDULED',
        reason: null,
        firedAt: null,
        completedAt: null,
        responseCoefficient: { status: 'CALIBRATED', calibratedAt: '2026-10-01' },
        tenantStrategy: { status: 'CONFIRMED' },
      };
      return {
        body: this.optimizationPreparation
          ? { ...defaults, ...this.optimizationPreparation }
          : defaults,
      };
    }
    const autoControlReply = this.autoControl(method, path, body, now);
    if (autoControlReply) return autoControlReply;
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/optimization/shadow-evaluations/latest`) {
      this.shadowReads += 1;
      return this.optimizationShadow ? { body: this.optimizationShadow } : { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND', title: 'Resource not found' } };
    }
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/optimization/governance-summary`) {
      this.governanceReads += 1;
      return this.optimizationGovernanceSummary
        ? { body: this.optimizationGovernanceSummary }
        : { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND', title: 'Resource not found' } };
    }
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/optimization/canary-bindings`) {
      const plantActive = this.optimizationCanaryBindings.find((b) => b.loopKey === 'PLANT' && b.status === 'ACTIVE');
      const activeSolver = plantActive
        ? { servingRef: plantActive.servingRef, source: 'SITE_LOOP_CANARY', loopKey: 'PLANT', deploymentRevisionId: null }
        : (this.optimizationGovernanceSummary?.activeSolver ?? {
            servingRef: 'builtin://hvac-recommendation-v1',
            source: 'DEFAULT',
            loopKey: 'PLANT',
            deploymentRevisionId: null,
          });
      return {
        body: {
          tenantId: principal.context.tenantId,
          siteId: SITE_ID,
          allowedSolverHosts: this.allowedSolverHosts,
          activeSolver,
          items: this.optimizationCanaryBindings,
        },
      };
    }
    const canaryPrefix = `/api/v1/sites/${SITE_ID}/optimization/canary-bindings/`;
    if (path.startsWith(canaryPrefix)) {
      const loopKey = decodeURIComponent(path.slice(canaryPrefix.length)).trim().toUpperCase();
      if (method === 'PUT') {
        const servingRef = String(body?.servingRef ?? '').trim();
        const status = String(body?.status ?? 'ACTIVE').trim().toUpperCase();
        if (servingRef.startsWith('http://') || servingRef.startsWith('https://')) {
          let parsed: URL;
          try {
            parsed = new URL(servingRef);
          } catch {
            return { status: 400, body: { status: 400, code: 'OPTIMIZATION_CANARY_REQUEST_INVALID', title: 'Invalid servingRef' } };
          }
          const allowed = this.allowedSolverHosts.some(
            (host) => host.toLowerCase() === parsed.host.toLowerCase() || host.toLowerCase() === parsed.hostname.toLowerCase(),
          );
          if (!allowed) {
            return {
              status: 422,
              body: {
                type: 'about:blank',
                title: 'Solver host not allowed',
                status: 422,
                detail: 'External solver host is not in the configured allowlist.',
                instance: path,
                code: 'OPTIMIZATION_SOLVER_HOST_NOT_ALLOWED',
                traceId: '0'.repeat(32),
                retryable: false,
              },
            };
          }
        }
        const existingIndex = this.optimizationCanaryBindings.findIndex((item) => item.loopKey === loopKey);
        const saved: Json = {
          id: existingIndex >= 0
            ? this.optimizationCanaryBindings[existingIndex].id
            : '01990000-2200-7000-8000-000000000099',
          tenantId: principal.context.tenantId,
          siteId: SITE_ID,
          loopKey,
          servingRef,
          status: status === 'DISABLED' ? 'DISABLED' : 'ACTIVE',
          createdAt: existingIndex >= 0 ? this.optimizationCanaryBindings[existingIndex].createdAt : now,
          updatedAt: now,
        };
        if (existingIndex >= 0) {
          this.optimizationCanaryBindings[existingIndex] = saved;
        } else {
          this.optimizationCanaryBindings.unshift(saved);
        }
        if (loopKey === 'PLANT' && saved.status === 'ACTIVE' && this.optimizationGovernanceSummary) {
          this.optimizationGovernanceSummary = {
            ...this.optimizationGovernanceSummary,
            activeSolver: { servingRef: saved.servingRef, source: 'SITE_LOOP_CANARY', loopKey: 'PLANT', deploymentRevisionId: null },
          };
        }
        return { body: saved };
      }
      if (method === 'DELETE') {
        const idx = this.optimizationCanaryBindings.findIndex((item) => item.loopKey === loopKey);
        if (idx < 0) {
          return { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND', title: 'Resource not found' } };
        }
        this.optimizationCanaryBindings.splice(idx, 1);
        if (loopKey === 'PLANT' && this.optimizationGovernanceSummary) {
          this.optimizationGovernanceSummary = {
            ...this.optimizationGovernanceSummary,
            activeSolver: { servingRef: 'builtin://hvac-recommendation-v1', source: 'DEFAULT', loopKey: 'PLANT', deploymentRevisionId: null },
          };
        }
        return { body: { deleted: true, siteId: SITE_ID, loopKey } };
      }
    }
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/edge-models`) {
      return {
        body: {
          tenantId: principal.context.tenantId,
          siteId: SITE_ID,
          generatedAt: now,
          ...this.edgeModelsState,
        },
      };
    }
    if (method === 'POST' && path === `/api/v1/sites/${SITE_ID}/edge-models/artifacts`) {
      const hp = (body?.hyperparams ?? {}) as Json;
      const sMin = Number(hp.supplyTempSetpointMinC ?? 6.5);
      const pts: string[] = Array.isArray(hp.targetPointCodes) ? hp.targetPointCodes : [];
      if (sMin < 4 || sMin > 18 || pts.some((p) => /HIGH_PRESSURE_TRIP|ESTOP/i.test(p))) {
        return {
          status: 422,
          body: {
            type: 'about:blank',
            title: 'Edge model validation failed',
            status: 422,
            detail: '参数越出设备安全物理边界（4–18°C）或尝试接管实时安全保护点位',
            instance: path,
            code: 'EDGE_MODEL_VALIDATION_FAILED',
            traceId: '0'.repeat(32),
            retryable: false,
          },
        };
      }
      const seq = this.edgeModelsState.artifacts.length + 1;
      const art = {
        id: `019a0000-0001-7000-8000-${String(seq).padStart(12, '0')}`,
        versionId: `019a0000-0001-7000-8000-${String(seq + 100).padStart(12, '0')}`,
        domain: String(body?.domain ?? 'EDGE_CONTROL'),
        modelKey: String(body?.modelKey ?? 'chiller-cop-opt'),
        version: String(body?.version ?? '1.2.0'),
        name: String(body?.name ?? `${body?.modelKey ?? 'model'}@${body?.version ?? '1.2.0'}`),
        objectUri: `edge-bundle://${body?.domain}/${body?.modelKey}/${body?.version}`,
        checksumSha256: 'b2'.repeat(32),
        maxShadowDeviation: Number(body?.maxShadowDeviation ?? 1.2),
        hyperparams: hp,
        gatewayId: typeof body?.gatewayId === 'string' ? body.gatewayId : undefined,
        signed: true,
        approvalStatus: 'PENDING',
        createdAt: now,
      };
      this.edgeModelsState.artifacts.unshift(art);
      return { status: 201, body: art };
    }
    const approveMatch = method === 'POST' ? path.match(new RegExp(`^/api/v1/sites/${SITE_ID}/edge-models/artifacts/([^/]+)/approve$`)) : null;
    if (approveMatch) {
      const art = this.edgeModelsState.artifacts.find((a) => a.id === approveMatch[1]);
      if (!art) return { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND', title: 'Not found' } };
      const decision = String(body?.decision ?? 'APPROVED');
      art.approvalStatus = decision;
      art.latestApprovalReason = String(body?.reason ?? '');
      const rec = {
        id: `019a0000-0002-7000-8000-${String(this.edgeModelsState.approvals.length + 1).padStart(12, '0')}`,
        artifactId: art.id,
        versionId: art.versionId,
        domain: art.domain,
        modelKey: art.modelKey,
        version: art.version,
        evaluationId: null,
        decision,
        actorType: 'USER',
        actorId: MY_ID,
        reason: String(body?.reason ?? ''),
        policyRevision: 'edge-mlops-v1',
        decidedAt: now,
      };
      this.edgeModelsState.approvals.unshift(rec);
      return { body: rec };
    }
    if (method === 'POST' && path === `/api/v1/sites/${SITE_ID}/edge-models/deployments`) {
      const art = this.edgeModelsState.artifacts.find((a) => a.id === body?.artifactId);
      if (!art) return { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND', title: 'Not found' } };
      const env = String(body?.environment ?? 'SHADOW');
      for (const prev of this.edgeModelsState.deployments) {
        if (prev.status === 'ACTIVE' && prev.environment === env && prev.modelKey === art.modelKey) {
          prev.status = 'RETIRED';
          prev.effectiveTo = now;
        }
      }
      const seq = this.edgeModelsState.deployments.length + 1;
      const gwId = String(body?.gatewayId || art.gatewayId || '018f3e00-4000-7000-8000-000000000100');
      const dep = {
        id: `019a0000-0003-7000-8000-${String(seq).padStart(12, '0')}`,
        artifactId: art.id,
        versionId: art.versionId,
        domain: art.domain,
        modelKey: art.modelKey,
        version: art.version,
        approvalId: '019a0000-0002-7000-8000-000000000001',
        environment: env,
        status: 'ACTIVE',
        servingRef: `edge-gateway://${gwId}`,
        gatewayId: gwId,
        revision: seq,
        effectiveFrom: now,
        effectiveTo: null,
        hyperparams: art.hyperparams,
      };
      this.edgeModelsState.deployments.unshift(dep);
      return {
        body: {
          deployment: dep,
          gatewayId: gwId,
          desiredBundles: [],
          shadowSyncStatus: 'SYNCED',
          shadowDesiredRevision: seq + 10,
        },
      };
    }
    const rbMatch = method === 'POST' ? path.match(new RegExp(`^/api/v1/sites/${SITE_ID}/edge-models/deployments/([^/]+)/rollback$`)) : null;
    if (rbMatch) {
      const dep = this.edgeModelsState.deployments.find((d) => d.id === rbMatch[1]);
      if (!dep) return { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND', title: 'Not found' } };
      dep.status = 'ROLLED_BACK';
      dep.effectiveTo = now;
      const prevArt = this.edgeModelsState.artifacts.find((a) => a.versionId !== dep.versionId && a.approvalStatus === 'APPROVED') ?? null;
      let restored = null;
      if (prevArt) {
        const seq = this.edgeModelsState.deployments.length + 1;
        restored = {
          id: `019a0000-0003-7000-8000-${String(seq).padStart(12, '0')}`,
          artifactId: prevArt.id,
          versionId: prevArt.versionId,
          domain: prevArt.domain,
          modelKey: prevArt.modelKey,
          version: prevArt.version,
          approvalId: '019a0000-0002-7000-8000-000000000001',
          environment: dep.environment,
          status: 'ACTIVE',
          servingRef: dep.servingRef,
          gatewayId: dep.gatewayId,
          revision: seq,
          effectiveFrom: now,
          effectiveTo: null,
          hyperparams: prevArt.hyperparams,
        };
        this.edgeModelsState.deployments.unshift(restored);
      }
      const rb = {
        id: `019a0000-0005-7000-8000-${String(this.edgeModelsState.rollbacks.length + 1).padStart(12, '0')}`,
        deploymentId: dep.id,
        fromVersionId: dep.versionId,
        toVersionId: restored ? restored.versionId : dep.versionId,
        fromVersion: dep.version,
        toVersion: restored ? restored.version : '',
        reason: String(body?.reason ?? '回退'),
        actorType: 'USER',
        actorId: MY_ID,
        status: 'APPLIED',
        requestedAt: now,
        appliedAt: now,
      };
      this.edgeModelsState.rollbacks.unshift(rb);
      return {
        body: {
          rollback: rb,
          restoredDeployment: restored,
          gatewayId: dep.gatewayId,
          desiredBundles: [],
          shadowSyncStatus: 'SYNCED',
          shadowDesiredRevision: 99,
        },
      };
    }
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/optimization/negative-samples`) {
      const windowDays = Number(query.get('windowDays') ?? '14');
      const sampleKind = (query.get('sampleKind') ?? 'ALL').toUpperCase();
      const limit = Number(query.get('limit') ?? '20');
      const offset = Number(query.get('offset') ?? '0');
      const filtered = this.optimizationNegativeSamples.filter(
        (item) => sampleKind === 'ALL' || item.sampleKind === sampleKind,
      );
      const items = filtered.slice(offset, offset + limit);
      return {
        body: {
          tenantId: principal.context.tenantId,
          siteId: SITE_ID,
          windowDays,
          sampleKind,
          total: filtered.length,
          limit,
          offset,
          hasMore: offset + items.length < filtered.length,
          items,
        },
      };
    }
    if (method === 'POST' && path === '/api/v1/optimization/runs') {
      if (!this.nextRecommendation) return { status: 502, body: fixture('optimization-run-declined.json') };
      this.optimization = this.nextRecommendation;
      return { status: 202, body: { optimizationRunId: this.optimization.runId, inputSnapshotId: this.optimization.recommendation.inputSnapshotId, status: 'READY' } };
    }
    const forecastMatch = method === 'GET' ? path.match(/^\/api\/v1\/sites\/([^/]+)\/forecast\/load$/) : null;
    if (forecastMatch) {
      return forecastMatch[1] === SITE_ID
        ? { body: replayForecast(fixture<Json>('forecast-load.json'), this.forecastOrigin ?? now, this.forecastScale) }
        : { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND', title: 'Resource not found' } };
    }
    const scheduleReply = this.schedules(method, path, query, body, now);
    if (scheduleReply) return scheduleReply;
    const billingReply = this.electricityBilling(method, path, query, body, now);
    if (billingReply) return billingReply;
    const recalcReply = this.accountingRecalc(method, path, query, body, csrfToken, now);
    if (recalcReply) return recalcReply;
    const holidaysReply = this.accountingHolidaysEndpoint(method, path, query, body, csrfToken, now);
    if (holidaysReply) return holidaysReply;
    if (path === `/api/v1/sites/${SITE_ID}/accounting/demand-policy`) {
      if (method === 'GET') return { body: this.demandPolicy };
      if (method === 'PUT' && body) {
        const meta = (body.meta as Json | undefined) ?? {};
        if (meta.expectedRevision !== this.demandPolicy.revision) {
          return { status: 409, body: { type: 'about:blank', title: 'Revision conflict', status: 409, detail: 'revision mismatch', instance: path, code: 'REGISTRY_REVISION_CONFLICT', traceId: '0'.repeat(32), retryable: false } };
        }
        this.demandPolicy = {
          ...this.demandPolicy,
          enabled: Boolean(body.enabled),
          billingMode: body.billingMode,
          monthlyDemandRatePerKW: body.monthlyDemandRatePerKW,
          contractDemandKW: body.contractDemandKW ?? null,
          targetDemandKW: body.targetDemandKW,
          warningShare: body.warningShare ?? this.demandPolicy.warningShare,
          staggerStartIntervalMinutes: body.staggerStartIntervalMinutes ?? this.demandPolicy.staggerStartIntervalMinutes,
          note: body.note ?? '',
          revision: Number(this.demandPolicy.revision) + 1,
          updatedBy: MY_ID,
          updatedByDisplay: 'E2E Admin',
          createdAt: this.demandPolicy.createdAt ?? now,
          updatedAt: now,
        };
        return { body: this.demandPolicy };
      }
    }
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/optimization/demand-shaving/latest`) {
      return this.demandShavingEvaluation
        ? { body: this.demandShavingEvaluation }
        : { status: 404, body: { type: 'about:blank', title: 'Not published', status: 404, detail: 'No demand-shaving evaluation yet.', instance: path, code: 'INTELLIGENCE_NOT_PUBLISHED', traceId: '0'.repeat(32), retryable: false } };
    }
    const meterRatiosReply = this.accountingMeterRatiosEndpoint(method, path, query, body, csrfToken, now);
    if (meterRatiosReply) return meterRatiosReply;
    const counterAuditReply = this.accountingCounterAuditEndpoint(method, path, query);
    if (counterAuditReply) return counterAuditReply;
    if (path.startsWith(`/api/v1/sites/${SITE_ID}/savings/`)) return this.savings(method, path, query, body, now);
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/reports/monthly`) {
      return { body: { items: this.reportSnapshots.filter((stored) => stored.month.startsWith(`${query.get('year')}-`)) } };
    }
    if (method === 'GET' && path.startsWith(`/api/v1/sites/${SITE_ID}/reports/monthly/`)) {
      const stored = this.reportSnapshots.find((candidate) => path.endsWith(`/${candidate.month}`));
      return stored ? { body: stored } : { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND', title: 'Resource not found' } };
    }
    if (method === 'POST' && path === '/api/v1/analytics/energy-series' && this.analyticsDenied) {
      return { status: 403, body: { type: 'about:blank', title: 'Analytics access denied', status: 403, detail: 'The requested Site is not authorized for Energy Analytics.', instance: path, code: 'ANALYTICS_ACCESS_DENIED', traceId: '0'.repeat(32), retryable: false } };
    }
    if (method === 'POST' && path === '/api/v1/analytics/energy-series') {
      const custom = this.energySeriesHandler?.(body!);
      if (custom) return custom;
      if (body?.breakdown === 'device') {
        const recorded = fixture<Json>('energy-breakdown.json');
        const devices = recorded.response.devices.filter((device: Json) => !this.unmeteredDeviceIds.includes(device.deviceId));
        return { body: replayEnergy({ ...recorded.response, devices }, body, Date.parse(recorded.recordedDay)) };
      }
      const recorded = fixture<Json>('energy-series.json')[body?.energyType];
      return { body: this.energyByDay && body?.granularity === 'day' ? replayEnergyDays(recorded, body) : replayEnergy(recorded, body!) };
    }

    if (method === 'GET' && path === '/api/v1/alarms') {
      if (this.alarmsDenied) {
        return {
          status: 403,
          body: {
            error: { code: 'FORBIDDEN', message: 'Alarm list access is forbidden.', details: {} },
            meta: { requestId: 'e2e' },
          },
        };
      }
      const activeFrom = query.get('activeFrom');
      const activeTo = query.get('activeTo');
      const items = this.alarms.filter((alarm) =>
        (!query.get('condition') || alarm.condition === query.get('condition'))
        && (!query.has('acknowledged') || Boolean(alarm.acknowledgement) === (query.get('acknowledged') === 'true'))
        && (!query.has('suppressed') || Boolean(alarm.suppression) === (query.get('suppressed') === 'true'))
        && (!query.get('severity') || alarm.currentSeverity === query.get('severity'))
        && (!activeTo || Date.parse(alarm.firstOccurredAt) <= Date.parse(activeTo))
        && (!activeFrom || alarm.condition === 'ACTIVE' || !alarm.clearedAt || Date.parse(alarm.clearedAt) >= Date.parse(activeFrom)));
      return { body: { data: items, meta: { nextCursor: null, hasMore: false, limit: 100, requestId: 'e2e' } } };
    }
    if (path === '/api/v1/alarm-rule-templates') {
      if (method === 'GET') {
        const statusFilter = query.get('status');
        const items = this.alarmRuleTemplates.filter((t) => !statusFilter || t.status === statusFilter);
        return { body: { data: { items: structuredClone(items) }, meta: { requestId: 'e2e' } } };
      }
      if (method === 'POST') {
        const authErr = this.authorizeAlarmTemplateWrite(path, csrfToken);
        if (authErr) return authErr;
        if (this.alarmRuleTemplates.some((t) => t.templateKey === body?.templateKey)) {
          return { status: 409, body: { type: 'about:blank', title: 'Conflict', status: 409, detail: 'Template key exists.', instance: path, code: 'ALARM_TEMPLATE_CONFLICT', traceId: '0'.repeat(32), retryable: false } };
        }
        const activePrincipal = this.principalOverride ?? principal;
        const tid = this.nextTemplateUuid('01930000-0000-7000-8000-');
        const rid = this.nextTemplateUuid('01930000-0000-7001-8000-');
        const nowIso = '2026-11-23T12:05:00Z';
        const hasInitial = Boolean(body?.initialSpec);
        const latestSpec = body?.initialSpec ? structuredClone(body.initialSpec) : undefined;
        const tmpl: Json = {
          templateId: tid,
          templateKey: String(body?.templateKey ?? ''),
          displayName: String(body?.displayName ?? ''),
          ...(body?.description ? { description: String(body.description) } : {}),
          deviceType: String(body?.deviceType ?? 'CHILLER'),
          ...(body?.thingModelCode ? { thingModelCode: String(body.thingModelCode) } : {}),
          alarmType: String(body?.alarmType ?? `template/${body?.templateKey ?? 'rule'}`),
          ruleKind: body?.ruleKind ?? 'THRESHOLD',
          defaultSeverity: body?.defaultSeverity ?? 'WARNING',
          defaultExecutionTarget: body?.defaultExecutionTarget ?? 'CLOUD',
          boundSiteIds: Array.isArray(body?.boundSiteIds) ? [...body.boundSiteIds] : [SITE_ID],
          latestVersion: hasInitial ? 1 : 0,
          ...(latestSpec ? { latestSpec } : {}),
          status: 'ACTIVE',
          createdBy: activePrincipal.principalId ?? MY_ID,
          updatedBy: activePrincipal.principalId ?? MY_ID,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        this.alarmRuleTemplates.unshift(tmpl);
        const releases: Json[] = hasInitial
          ? [{
              releaseId: rid,
              templateId: tid,
              version: 1,
              ruleSpec: structuredClone(latestSpec),
              ...(body?.changeNote ? { changeNote: String(body.changeNote) } : {}),
              publishedBy: activePrincipal.principalId ?? MY_ID,
              publishedByName: activePrincipal.displayName ?? '值班工程师',
              publishedAt: nowIso,
            }]
          : [];
        this.alarmRuleTemplateReleases[tid] = releases;
        return { status: 201, body: { data: { template: structuredClone(tmpl), releases: structuredClone(releases) }, meta: { requestId: 'e2e' } } };
      }
    }
    const tmplSubMatch = path.match(/^\/api\/v1\/alarm-rule-templates\/([^/]+)(?:\/(releases|sites|preview-rollout|rollout))?$/);
    if (tmplSubMatch) {
      const templateId = decodeURIComponent(tmplSubMatch[1] ?? '');
      const sub = tmplSubMatch[2] ?? '';
      const tmpl = this.alarmRuleTemplates.find((t) => t.templateId === templateId);
      if (!tmpl) {
        return { status: 404, body: { type: 'about:blank', title: 'Not Found', status: 404, detail: 'Template not found.', instance: path, code: 'NOT_FOUND', traceId: '0'.repeat(32), retryable: false } };
      }
      if (!sub && method === 'GET') {
        const releases = this.alarmRuleTemplateReleases[templateId] ?? [];
        return { body: { data: { template: structuredClone(tmpl), releases: structuredClone(releases) }, meta: { requestId: 'e2e' } } };
      }
      if (!sub && method === 'PUT') {
        const authErr = this.authorizeAlarmTemplateWrite(path, csrfToken);
        if (authErr) return authErr;
        tmpl.displayName = String(body?.displayName ?? tmpl.displayName);
        if (body?.description !== undefined) tmpl.description = String(body.description);
        tmpl.deviceType = String(body?.deviceType ?? tmpl.deviceType);
        if (body?.thingModelCode !== undefined) tmpl.thingModelCode = String(body.thingModelCode);
        tmpl.defaultSeverity = body?.defaultSeverity ?? tmpl.defaultSeverity;
        tmpl.defaultExecutionTarget = body?.defaultExecutionTarget ?? tmpl.defaultExecutionTarget;
        if (body?.status) tmpl.status = body.status;
        tmpl.updatedAt = '2026-11-23T12:08:00Z';
        return { body: { data: structuredClone(tmpl), meta: { requestId: 'e2e' } } };
      }
      if (sub === 'releases' && method === 'GET') {
        return { body: { data: { items: structuredClone(this.alarmRuleTemplateReleases[templateId] ?? []) }, meta: { requestId: 'e2e' } } };
      }
      if (sub === 'releases' && method === 'POST') {
        const authErr = this.authorizeAlarmTemplateWrite(path, csrfToken);
        if (authErr) return authErr;
        const activePrincipal = this.principalOverride ?? principal;
        const nextVer = Number(tmpl.latestVersion ?? 0) + 1;
        const rel: Json = {
          releaseId: this.nextTemplateUuid('01930000-0000-7002-8000-'),
          templateId,
          version: nextVer,
          ruleSpec: structuredClone(body?.ruleSpec),
          ...(body?.changeNote ? { changeNote: String(body.changeNote) } : {}),
          publishedBy: activePrincipal.principalId ?? MY_ID,
          publishedByName: activePrincipal.displayName ?? '值班工程师',
          publishedAt: '2026-11-23T12:10:00Z',
        };
        this.alarmRuleTemplateReleases[templateId] = [rel, ...(this.alarmRuleTemplateReleases[templateId] ?? [])];
        tmpl.latestVersion = nextVer;
        tmpl.latestSpec = structuredClone(body?.ruleSpec);
        tmpl.defaultSeverity = body?.ruleSpec?.severity ?? tmpl.defaultSeverity;
        tmpl.defaultExecutionTarget = body?.ruleSpec?.executionTarget ?? tmpl.defaultExecutionTarget;
        tmpl.updatedAt = '2026-11-23T12:10:00Z';
        return { status: 201, body: { data: structuredClone(rel), meta: { requestId: 'e2e' } } };
      }
      if (sub === 'sites' && method === 'PUT') {
        const authErr = this.authorizeAlarmTemplateWrite(path, csrfToken);
        if (authErr) return authErr;
        tmpl.boundSiteIds = Array.isArray(body?.siteIds) ? [...body.siteIds] : [];
        tmpl.updatedAt = '2026-11-23T12:11:00Z';
        return { body: { data: structuredClone(tmpl), meta: { requestId: 'e2e' } } };
      }
      if (sub === 'preview-rollout' && method === 'POST') {
        const releases = this.alarmRuleTemplateReleases[templateId] ?? [];
        const targetVer = body?.version ?? tmpl.latestVersion;
        const rel = releases.find((r) => r.version === targetVer) ?? releases[0];
        if (!rel) {
          return { status: 400, body: { type: 'about:blank', title: 'Bad Request', status: 400, detail: 'Template has no release.', instance: path, code: 'ALARM_TEMPLATE_NO_RELEASE', traceId: '0'.repeat(32), retryable: false } };
        }
        const targetSites: string[] = Array.isArray(body?.siteIds) && body.siteIds.length > 0 ? body.siteIds : (tmpl.boundSiteIds ?? [SITE_ID]);
        const preview = this.buildTemplateRolloutPreview(tmpl, rel, targetSites);
        return { body: { data: preview, meta: { requestId: 'e2e' } } };
      }
      if (sub === 'rollout' && method === 'POST') {
        const authErr = this.authorizeAlarmTemplateWrite(path, csrfToken);
        if (authErr) return authErr;
        const activePrincipal = this.principalOverride ?? principal;
        const releases = this.alarmRuleTemplateReleases[templateId] ?? [];
        const targetVer = body?.version ?? tmpl.latestVersion;
        const rel = releases.find((r) => r.version === targetVer) ?? releases[0];
        if (!rel) {
          return { status: 400, body: { type: 'about:blank', title: 'Bad Request', status: 400, detail: 'Template has no release.', instance: path, code: 'ALARM_TEMPLATE_NO_RELEASE', traceId: '0'.repeat(32), retryable: false } };
        }
        const targetSites: string[] = Array.isArray(body?.siteIds) && body.siteIds.length > 0 ? body.siteIds : (tmpl.boundSiteIds ?? [SITE_ID]);
        const preview = this.buildTemplateRolloutPreview(tmpl, rel, targetSites);
        const spec = rel.ruleSpec;
        const outcomes: Json[] = [];
        let totalAppliedSites = 0;
        let totalPreservedOverrides = 0;
        let totalConflicts = 0;

        for (const sp of preview.sites) {
          if (sp.siteId !== SITE_ID || sp.matchedRuleCount === 0) {
            outcomes.push({
              siteId: sp.siteId,
              status: 'SKIPPED',
              preservedOverrideCount: 0,
              conflictCount: 0,
              changedRuleCount: 0,
              createdRuleCount: 0,
              detail: '未匹配模板派生规则。',
            });
            continue;
          }
          const changedRuleIds: string[] = [];
          for (const rule of this.alarmRules) {
            if (rule.templateKey !== tmpl.templateKey) continue;
            const overridden: string[] = Array.isArray(rule.overriddenFields) ? rule.overriddenFields : [];
            let touched = false;
            if (!this.isFieldOverridden(overridden, 'severity') && rule.severity !== spec.severity) {
              rule.severity = spec.severity;
              touched = true;
            }
            if (!this.isFieldOverridden(overridden, 'executionTarget') && (rule.executionTarget ?? 'CLOUD') !== spec.executionTarget) {
              rule.executionTarget = spec.executionTarget;
              touched = true;
            }
            if (!this.isFieldOverridden(overridden, 'raise') && !this.templateSpecEqualsRuleRaise(rule.raise, spec.raise)) {
              rule.raise = this.applyConditionSpecToRule(rule.raise, spec.raise);
              touched = true;
            }
            if (touched) changedRuleIds.push(rule.ruleId);
          }
          let newRev = this.alarmRuleBundleRevision;
          if (changedRuleIds.length > 0) {
            const pub = this.computeAlarmRulePublishResult(activePrincipal, changedRuleIds, body?.changeNote ?? `模板 ${tmpl.displayName} v${rel.version} 下发同步`);
            newRev = pub.bundleRevision;
          }
          totalAppliedSites += 1;
          totalPreservedOverrides += sp.preservedOverrideCount;
          totalConflicts += sp.conflictCount;
          outcomes.push({
            siteId: sp.siteId,
            status: 'APPLIED',
            bundleRevision: newRev,
            preservedOverrideCount: sp.preservedOverrideCount,
            conflictCount: sp.conflictCount,
            changedRuleCount: changedRuleIds.length,
            createdRuleCount: 0,
          });
        }
        return {
          body: {
            data: {
              batchId: this.nextTemplateUuid('01930000-0000-7003-8000-'),
              templateId: tmpl.templateId,
              templateVersion: rel.version,
              createdBy: activePrincipal.principalId ?? MY_ID,
              createdAt: '2026-11-23T12:12:00Z',
              outcomes,
              totalAppliedSites,
              totalPreservedOverrides,
              totalConflicts,
            },
            meta: { requestId: 'e2e' },
          },
        };
      }
    }
    if (method === 'GET' && path === '/api/v1/alarm-rules/template-drift') {
      if (query.get('siteId') !== SITE_ID) {
        return { body: { data: { siteId: query.get('siteId') ?? SITE_ID, bundleRevision: 0, items: [] }, meta: { requestId: 'e2e' } } };
      }
      const items: Json[] = [];
      for (const rule of this.alarmRules) {
        if (!rule.templateKey) continue;
        const tmpl = this.alarmRuleTemplates.find((t) => t.templateKey === rule.templateKey);
        if (!tmpl || !tmpl.latestSpec) continue;
        const spec = tmpl.latestSpec;
        const overridden: string[] = Array.isArray(rule.overriddenFields) ? rule.overriddenFields : [];
        const diffs: Json[] = [];
        const driftedFields: string[] = [];

        const severityOver = this.isFieldOverridden(overridden, 'severity');
        const severityDrift = rule.severity !== spec.severity;
        if (severityOver || severityDrift) {
          driftedFields.push('severity');
          diffs.push({
            field: 'severity',
            label: '严重程度',
            siteValue: rule.severity,
            templateValue: spec.severity,
            isOverridden: severityOver,
            drifted: severityDrift,
          });
        }
        const targetOver = this.isFieldOverridden(overridden, 'executionTarget');
        const targetDrift = (rule.executionTarget ?? 'CLOUD') !== spec.executionTarget;
        if (targetOver || targetDrift) {
          driftedFields.push('executionTarget');
          diffs.push({
            field: 'executionTarget',
            label: '执行位置',
            siteValue: rule.executionTarget ?? 'CLOUD',
            templateValue: spec.executionTarget,
            isOverridden: targetOver,
            drifted: targetDrift,
          });
        }
        const raiseOver = this.isFieldOverridden(overridden, 'raise');
        const raiseDrift = !this.templateSpecEqualsRuleRaise(rule.raise, spec.raise);
        if (raiseOver || raiseDrift) {
          driftedFields.push('raise');
          diffs.push({
            field: 'raise',
            label: '触发条件',
            siteValue: this.formatConditionValue(rule.raise),
            templateValue: this.formatConditionValue(spec.raise),
            isOverridden: raiseOver,
            drifted: raiseDrift,
          });
        }

        if (diffs.length > 0 || overridden.length > 0) {
          items.push({
            ruleId: rule.ruleId,
            ruleTitle: rule.title,
            templateId: tmpl.templateId,
            templateKey: tmpl.templateKey,
            templateName: tmpl.displayName,
            templateVersion: tmpl.latestVersion,
            overriddenFields: [...overridden],
            driftedFields,
            diffs,
          });
        }
      }
      return {
        body: {
          data: { siteId: SITE_ID, bundleRevision: this.alarmRuleBundleRevision, items },
          meta: { requestId: 'e2e' },
        },
      };
    }
    const resetTmplMatch = method === 'POST' ? path.match(/^\/api\/v1\/alarm-rules\/([^/]+)\/reset-template$/) : null;
    if (resetTmplMatch) {
      const authErr = this.authorizeAlarmTemplateWrite(path, csrfToken);
      if (authErr) return authErr;
      if (query.get('siteId') !== SITE_ID) {
        return { status: 404, body: { type: 'about:blank', title: 'Not Found', status: 404, detail: 'Site not found.', instance: path, code: 'SITE_NOT_FOUND', traceId: '0'.repeat(32), retryable: false } };
      }
      const ruleId = decodeURIComponent(resetTmplMatch[1] ?? '');
      const rule = this.alarmRules.find((r: Json) => r.ruleId === ruleId);
      if (!rule || !rule.templateKey) {
        return { status: 404, body: { type: 'about:blank', title: 'Not Found', status: 404, detail: 'Rule or template binding not found.', instance: path, code: 'NOT_FOUND', traceId: '0'.repeat(32), retryable: false } };
      }
      const tmpl = this.alarmRuleTemplates.find((t) => t.templateKey === rule.templateKey);
      if (!tmpl?.latestSpec) {
        return { status: 400, body: { type: 'about:blank', title: 'Bad Request', status: 400, detail: 'Template has no release.', instance: path, code: 'ALARM_TEMPLATE_NO_RELEASE', traceId: '0'.repeat(32), retryable: false } };
      }
      const spec = tmpl.latestSpec;
      const fieldsFilter: string[] | null = Array.isArray(body?.fields) && body.fields.length > 0 ? body.fields : null;
      const shouldReset = (name: string) => !fieldsFilter || fieldsFilter.some((f) => f === name || f.startsWith(`${name}.`));
      if (shouldReset('severity')) rule.severity = spec.severity;
      if (shouldReset('executionTarget')) rule.executionTarget = spec.executionTarget;
      if (shouldReset('raise')) rule.raise = this.applyConditionSpecToRule(rule.raise, spec.raise);
      if (!fieldsFilter) {
        rule.overriddenFields = [];
      } else {
        rule.overriddenFields = (Array.isArray(rule.overriddenFields) ? rule.overriddenFields : [])
          .filter((f: string) => !fieldsFilter.some((t) => f === t || f.startsWith(`${t}.`)));
      }
      const activePrincipal = this.principalOverride ?? principal;
      const pub = this.computeAlarmRulePublishResult(activePrincipal, [rule.ruleId], body?.changeNote ?? '一键还原为基准模板默认值');
      return { body: { data: pub, meta: { requestId: 'e2e' } } };
    }
    if (method === 'GET' && path === '/api/v1/alarm-rules') {
      if (query.get('siteId') === SITE_ID) {
        return {
          body: {
            data: this.alarmRules,
            meta: {
              requestId: 'e2e',
              bundleRevision: this.alarmRuleBundleRevision,
              bundleDigest: this.alarmRuleBundleDigest,
            },
          },
        };
      }
      return { body: { data: [], meta: { requestId: 'e2e' } } };
    }
    if (method === 'POST' && path === '/api/v1/alarm-rules/diff') {
      const activePrincipal = this.principalOverride ?? principal;
      const expectedCsrf = activePrincipal.session?.csrfToken ?? principal.session.csrfToken;
      if (!csrfToken || csrfToken !== expectedCsrf) {
        return { status: 403, body: { type: 'about:blank', title: 'Forbidden', status: 403, detail: 'CSRF token required.', instance: path, code: 'CSRF_INVALID', traceId: '0'.repeat(32), retryable: false } };
      }
      if (query.get('siteId') !== SITE_ID) {
        return { status: 404, body: { type: 'about:blank', title: 'Not Found', status: 404, detail: 'Site not found.', instance: path, code: 'SITE_NOT_FOUND', traceId: '0'.repeat(32), retryable: false } };
      }
      const drafts = Array.isArray(body?.rules) ? body.rules : [];
      const { diff } = this.evaluateAlarmRuleBundleDraft(drafts);
      return { body: { data: diff, meta: { requestId: 'e2e' } } };
    }
    if (method === 'POST' && path === '/api/v1/alarm-rules/compile-edge') {
      const activePrincipal = this.principalOverride ?? principal;
      const expectedCsrf = activePrincipal.session?.csrfToken ?? principal.session.csrfToken;
      if (!csrfToken || csrfToken !== expectedCsrf) {
        return { status: 403, body: { type: 'about:blank', title: 'Forbidden', status: 403, detail: 'CSRF token required.', instance: path, code: 'CSRF_INVALID', traceId: '0'.repeat(32), retryable: false } };
      }
      if (query.get('siteId') !== SITE_ID) {
        return { status: 404, body: { type: 'about:blank', title: 'Not Found', status: 404, detail: 'Site not found.', instance: path, code: 'SITE_NOT_FOUND', traceId: '0'.repeat(32), retryable: false } };
      }
      const hasDrafts = Array.isArray(body?.rules);
      const sourceRules = hasDrafts ? body.rules : this.alarmRules;
      const compiled = compileSiteRulesEdgeMock(
        SITE_ID,
        this.alarmRuleBundleRevision,
        hasDrafts ? '' : this.alarmRuleBundleDigest,
        sourceRules,
        now,
      );
      if (compiled.issues.length > 0) {
        const hasGraphErr = (compiled.issues as Json[]).some((i) => ['RULE_CYCLE_DETECTED', 'UNKNOWN_DEPENDENCY', 'MAX_LINKAGE_HOPS_EXCEEDED'].includes(String(i.code)));
        return {
          status: 422,
          body: {
            type: 'about:blank',
            title: 'Unprocessable Entity',
            status: 422,
            detail: String(compiled.issues[0]?.message ?? 'Invalid rule bundle draft.'),
            instance: path,
            code: hasGraphErr ? 'ALARM_RULE_GRAPH_INVALID' : 'ALARM_RULE_DRAFT_INVALID',
            traceId: '0'.repeat(32),
            retryable: false,
          },
        };
      }
      return { body: { data: compiled.result, meta: { requestId: 'e2e' } } };
    }
    if (method === 'PUT' && path === '/api/v1/alarm-rules') {
      const denied = this.authorizeAlarmRulePublish(path, csrfToken);
      if (denied) return denied;
      if (query.get('siteId') !== SITE_ID) {
        return { status: 404, body: { type: 'about:blank', title: 'Not Found', status: 404, detail: 'Site not found.', instance: path, code: 'SITE_NOT_FOUND', traceId: '0'.repeat(32), retryable: false } };
      }
      if (body?.expectedRevision !== this.alarmRuleBundleRevision) {
        return {
          status: 409,
          body: {
            type: 'about:blank',
            title: 'Conflict',
            status: 409,
            detail: 'Alarm rule bundle revision has changed.',
            instance: path,
            code: 'ALARM_RULE_BUNDLE_CONFLICT',
            traceId: '0'.repeat(32),
            retryable: false,
          },
        };
      }
      const drafts = Array.isArray(body?.rules) ? body.rules : [];
      const { diff } = this.evaluateAlarmRuleBundleDraft(drafts);
      if (!diff.valid) {
        const hasGraphErr = (diff.issues as Json[]).some((i) => ['RULE_CYCLE_DETECTED', 'UNKNOWN_DEPENDENCY', 'MAX_LINKAGE_HOPS_EXCEEDED'].includes(String(i.code)));
        return {
          status: 422,
          body: {
            type: 'about:blank',
            title: 'Unprocessable Entity',
            status: 422,
            detail: 'Invalid rule bundle draft.',
            instance: path,
            code: hasGraphErr ? 'ALARM_RULE_GRAPH_INVALID' : 'ALARM_RULE_DRAFT_INVALID',
            traceId: '0'.repeat(32),
            retryable: false,
          },
        };
      }
      const changeNote = typeof body?.changeNote === 'string' && body.changeNote.trim() ? body.changeNote.trim() : undefined;
      const result = this.applyAlarmRuleBundleRevision(drafts, 'WEB_WORKBENCH', changeNote, undefined, now);
      return { body: { data: result, meta: { requestId: 'e2e' } } };
    }
    if (method === 'GET' && path === '/api/v1/alarm-rules/revisions') {
      if (query.get('siteId') !== SITE_ID) {
        return { status: 404, body: { type: 'about:blank', title: 'Not Found', status: 404, detail: 'Site not found.', instance: path, code: 'SITE_NOT_FOUND', traceId: '0'.repeat(32), retryable: false } };
      }
      const limit = Math.max(1, Number(query.get('limit') ?? 30));
      return {
        body: {
          data: {
            currentRevision: this.alarmRuleBundleRevision,
            items: this.alarmRuleRevisions.slice(0, limit),
          },
          meta: { requestId: 'e2e' },
        },
      };
    }
    const rollbackMatch = path.match(/^\/api\/v1\/alarm-rules\/revisions\/(\d+)\/rollback$/);
    if (method === 'POST' && rollbackMatch) {
      const denied = this.authorizeAlarmRulePublish(path, csrfToken);
      if (denied) return denied;
      if (query.get('siteId') !== SITE_ID) {
        return { status: 404, body: { type: 'about:blank', title: 'Not Found', status: 404, detail: 'Site not found.', instance: path, code: 'SITE_NOT_FOUND', traceId: '0'.repeat(32), retryable: false } };
      }
      const targetRev = Number(rollbackMatch[1]);
      const snapshot = this.alarmRuleRevisionSnapshots.get(targetRev);
      if (!snapshot) {
        return { status: 404, body: { type: 'about:blank', title: 'Not Found', status: 404, detail: 'Revision not found.', instance: path, code: 'RESOURCE_NOT_FOUND', traceId: '0'.repeat(32), retryable: false } };
      }
      if (body?.expectedRevision !== undefined && body.expectedRevision !== this.alarmRuleBundleRevision) {
        return {
          status: 409,
          body: {
            type: 'about:blank',
            title: 'Conflict',
            status: 409,
            detail: 'Alarm rule bundle revision has changed.',
            instance: path,
            code: 'ALARM_RULE_BUNDLE_CONFLICT',
            traceId: '0'.repeat(32),
            retryable: false,
          },
        };
      }
      const note = typeof body?.changeNote === 'string' && body.changeNote.trim()
        ? body.changeNote.trim()
        : `回滚至版本 v${targetRev}`;
      const result = this.applyAlarmRuleBundleRevision(snapshot, 'ROLLBACK', note, targetRev, now);
      return { body: { data: result, meta: { requestId: 'e2e' } } };
    }
    if (method === 'POST' && path === '/api/v1/alarm-rules/simulate') {
      if (!csrfToken) {
        return { status: 403, body: { type: 'about:blank', title: 'Forbidden', status: 403, detail: 'CSRF token required.', instance: path, code: 'CSRF_INVALID', traceId: '0'.repeat(32), retryable: false } };
      }
      if (query.get('siteId') !== SITE_ID) {
        return { status: 404, body: { type: 'about:blank', title: 'Not Found', status: 404, detail: 'Site not found.', instance: path, code: 'SITE_NOT_FOUND', traceId: '0'.repeat(32), retryable: false } };
      }
      const draftInput = body?.ruleDraft && typeof body.ruleDraft === 'object' ? body.ruleDraft : null;
      const rule = draftInput
        ? { ...draftInput, ruleId: draftInput.ruleId ?? body?.ruleId }
        : this.alarmRules.find((candidate) => candidate.ruleId === body?.ruleId);
      if (!rule) {
        return { status: 404, body: { type: 'about:blank', title: 'Not Found', status: 404, detail: 'Alarm rule not found.', instance: path, code: 'RESOURCE_NOT_FOUND', traceId: '0'.repeat(32), retryable: false } };
      }
      const rawSteps = Array.isArray(body?.steps) ? body.steps : [];
      if (rawSteps.length === 0 || rawSteps.length > 32) {
        return { status: 400, body: { type: 'about:blank', title: 'Bad Request', status: 400, detail: 'Steps out of range.', instance: path, code: 'INVALID_ARGUMENT', traceId: '0'.repeat(32), retryable: false } };
      }
      const baseMs = Date.parse('2026-11-17T10:00:00Z');
      const deps: string[] = Array.isArray(rule.dependsOnRuleIds) ? rule.dependsOnRuleIds : [];
      const gate: string = typeof body?.dependencyGate === 'string'
        ? body.dependencyGate
        : (typeof rule.dependencyGate === 'string' ? rule.dependencyGate : 'NONE');
      const ruleActions: Json[] = Array.isArray(body?.actions)
        ? body.actions
        : (Array.isArray(rule.actions) ? rule.actions : []);
      let active = false;
      let firstNumeric: number | undefined;
      const stepsOut = rawSteps.map((stepIn: Json, idx: number) => {
        const readingsList = Array.isArray(stepIn?.readings) ? stepIn.readings : [];
        const byPoint = new Map<string, unknown>(readingsList.map((r: Json) => [r.pointCode, r.value]));
        const tempVal = byPoint.get('supply_water_temperature') ?? byPoint.get('return_water_temperature');
        const numTemp = typeof tempVal === 'number' ? tempVal : Number.NaN;
        if (firstNumeric === undefined && Number.isFinite(numTemp)) firstNumeric = numTemp;
        const upstreamSet = new Set<string>(Array.isArray(stepIn?.upstreamActiveRuleIds) ? stepIn.upstreamActiveRuleIds : []);
        const depsSatisfied = deps.length === 0 || gate === 'NONE'
          || (gate === 'ANY_ACTIVE' ? deps.some((id) => upstreamSet.has(id)) : deps.every((id) => upstreamSet.has(id)));
        let status: 'MATCHED' | 'NOT_MATCHED' | 'INDETERMINATE' = 'NOT_MATCHED';
        let effect: 'NONE' | 'PUBLISH' | 'CLEAR' = 'NONE';
        const matchedReasons: string[] = [];
        if (rule.raise?.kind === 'SLOPE') {
          const delta = typeof rule.raise?.delta === 'number' ? rule.raise.delta : 2;
          if (!active) {
            if (Number.isFinite(numTemp) && firstNumeric !== undefined && numTemp - firstNumeric >= delta) {
              if (!depsSatisfied) {
                matchedReasons.push('前置上游告警未全部激活');
              } else {
                status = 'MATCHED';
                effect = 'PUBLISH';
                active = true;
                matchedReasons.push('达到触发条件', '斜率变化达标');
              }
            } else {
              matchedReasons.push('未触发告警条件');
            }
          } else if (Number.isFinite(numTemp) && numTemp <= 8 && byPoint.get('run_state') === 'RUNNING') {
            status = 'MATCHED';
            effect = 'CLEAR';
            active = false;
            matchedReasons.push('满足恢复条件');
          } else {
            status = 'MATCHED';
            matchedReasons.push('告警保持活动');
          }
        } else {
          if (!active && Number.isFinite(numTemp) && numTemp <= 10.5) {
            if (!depsSatisfied) {
              matchedReasons.push('前置上游告警未全部激活');
            } else {
              status = 'MATCHED';
              effect = 'PUBLISH';
              active = true;
              matchedReasons.push('达到触发条件');
            }
          } else if (active && Number.isFinite(numTemp) && numTemp >= 11.5) {
            status = 'MATCHED';
            effect = 'CLEAR';
            active = false;
            matchedReasons.push('满足恢复条件');
          } else {
            status = active ? 'MATCHED' : 'NOT_MATCHED';
            matchedReasons.push(active ? '告警保持活动' : '未触发告警条件');
          }
        }
        const plannedActions = effect === 'NONE'
          ? []
          : ruleActions
            .filter((action) => {
              const trig = action.triggerOn ?? 'RAISE';
              return (effect === 'PUBLISH' && (trig === 'RAISE' || trig === 'BOTH'))
                || (effect === 'CLEAR' && (trig === 'CLEAR' || trig === 'BOTH'));
            })
            .map((action) => ({
              kind: action.kind,
              triggerOn: action.triggerOn ?? 'RAISE',
              target: String(action.workOrderTitle ?? action.targetDeviceId ?? action.webhookUrl ?? '目标'),
              summary:
                action.kind === 'WORK_ORDER'
                  ? `work order [${String(action.workOrderPriority ?? 'HIGH')}]: ${String(action.workOrderTitle ?? '处理告警')}`
                  : action.kind === 'PROTECTION_COMMAND'
                    ? `protection command ${String(action.targetPointCode ?? 'setpoint')}`
                    : `webhook ${String(action.webhookUrl ?? '')}`,
            }));
        return {
          step: idx + 1,
          evaluatedAt: new Date(baseMs + idx * 60_000).toISOString(),
          status,
          effect,
          active,
          matchedReasons,
          ...(plannedActions.length > 0 ? { plannedActions } : {}),
        };
      });
      return {
        body: {
          data: {
            ruleId: rule.ruleId,
            title: rule.title,
            hopDepth: typeof rule.hopDepth === 'number' ? rule.hopDepth : 0,
            ...(deps.length > 0 ? { dependsOnRuleIds: deps, dependencyGate: gate } : {}),
            ...(ruleActions.length > 0 ? { actions: ruleActions } : {}),
            finalActive: active,
            steps: stepsOut,
          },
          meta: { requestId: 'e2e' },
        },
      };
    }
    if (method === 'GET' && path === '/api/v1/alarm-rules/dead-letters') {
      if (query.get('siteId') !== SITE_ID) {
        return { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND', title: 'Resource not found' } };
      }
      return { body: { data: this.alarmRuleDeadLetters, meta: { requestId: 'e2e' } } };
    }
    const ruleDlqReplay = path.match(/^\/api\/v1\/alarm-rules\/dead-letters\/([^/]+)\/replay$/);
    if (method === 'POST' && ruleDlqReplay) {
      if (!csrfToken) return { status: 403, body: { status: 403, code: 'CSRF_INVALID', title: 'Forbidden' } };
      if (query.get('siteId') !== SITE_ID) return { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND' } };
      const outboxId = ruleDlqReplay[1];
      if (this.replayedRuleDlqIds.has(outboxId)) {
        return { body: { data: { outboxId, siteId: SITE_ID, status: 'PENDING' }, meta: { requestId: 'e2e' } } };
      }
      const idx = this.alarmRuleDeadLetters.findIndex((item) => item.outboxId === outboxId);
      if (idx === -1) return { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND' } };
      this.alarmRuleDeadLetters.splice(idx, 1);
      this.replayedRuleDlqIds.add(outboxId);
      return { body: { data: { outboxId, siteId: SITE_ID, status: 'PENDING' }, meta: { requestId: 'e2e' } } };
    }
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/alarm-routing`) {
      return { body: { data: this.siteAlarmRouting, meta: { requestId: 'e2e' } } };
    }
    if (method === 'POST' && path === `/api/v1/sites/${SITE_ID}/alarm-routing/reload`) {
      if (!csrfToken) return { status: 403, body: { status: 403, code: 'CSRF_INVALID', title: 'Forbidden' } };
      const changed = this.routingChangedOnNextReload;
      if (changed) {
        this.siteAlarmRouting = {
          ...this.siteAlarmRouting,
          reloadCount: Number(this.siteAlarmRouting.reloadCount ?? 0) + 1,
          loadedAt: now,
          configDigest: `9b1f2e3c4d5a60718293a4b5c6d7e8f90123456789abcdef0123456789${String(Number(this.siteAlarmRouting.reloadCount ?? 0) + 1).padStart(4, '0')}`,
        };
      }
      return { body: { data: { ...this.siteAlarmRouting, changed }, meta: { requestId: 'e2e' } } };
    }
    const alarmMatch = path.match(/^\/api\/v1\/alarms\/([^/]+)(?:\/(ack|assign|unassign|suppress|unsuppress|evaluations))?$/);
    if (alarmMatch) {
      const alarm = this.alarms.find((candidate) => candidate.alarmId === alarmMatch[1]);
      if (!alarm) return { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND' } };
      if (method === 'GET' && alarmMatch[2] === 'evaluations') {
        const limit = Math.min(100, Math.max(1, Number(query.get('limit') ?? 25)));
        const items = (this.alarmEvaluations[alarm.alarmId] ?? [{
          evaluatedAt: alarm.firstOccurredAt,
          policyRevisionId: alarm.ruleRevision,
          assignmentId: '01910000-b000-7000-8000-00000000000b',
          inputRevision: 'eval-rev-1',
          status: 'MATCHED',
          effect: 'PUBLISH',
          snapshot: {
            asOf: alarm.firstOccurredAt,
            siteId: alarm.siteId,
            tenantId: alarm.tenantId,
            subjectType: 'SITE',
            subjectId: alarm.siteId,
            correlationId: alarm.incidentCorrelationId,
            inputRevision: 'eval-rev-1',
            inputs: {
              '01910000-0000-7000-8000-000000000005/return_water_temperature': { key: '01910000-0000-7000-8000-000000000005/return_water_temperature', present: true, value: { type: 'NUMBER', number: 10.2 }, quality: 'GOOD' },
              '01910000-0000-7000-8000-000000000002/power_total': { key: '01910000-0000-7000-8000-000000000002/power_total', present: true, value: { type: 'NUMBER', number: 372.5 }, quality: 'GOOD' },
            },
          },
          activeIncidentCorrelationId: alarm.incidentCorrelationId,
        }]).slice(0, limit);
        return { body: { data: { schemaVersion: 1, alarmId: alarm.alarmId, items }, meta: { requestId: 'e2e' } } };
      }
      if (method === 'POST' && alarmMatch[2] === 'ack') {
        alarm.acknowledgement = { acknowledgedAt: now, acknowledgedBy: MY_ID, ...(body?.comment ? { comment: body.comment } : {}) };
        this.appendAlarmEntry(alarm, 'ACKNOWLEDGE', body?.comment ?? '', now);
      } else if (method === 'POST' && alarmMatch[2] === 'assign') {
        alarm.assigneeId = body?.assigneeId;
        this.appendAlarmEntry(alarm, 'ASSIGN', body?.reason ?? '', now);
      } else if (method === 'POST' && alarmMatch[2] === 'unassign') {
        delete alarm.assigneeId;
        this.appendAlarmEntry(alarm, 'UNASSIGN', body?.reason ?? '', now);
      } else if (method === 'POST' && alarmMatch[2] === 'suppress') {
        alarm.suppression = {
          startsAt: now,
          expiresAt: body?.suppressedUntil,
          reason: body?.reason ?? '',
          actorId: MY_ID,
          policyRevision: '1',
        };
        this.appendAlarmEntry(alarm, 'SUPPRESS', body?.reason ?? '', now);
      } else if (method === 'POST' && alarmMatch[2] === 'unsuppress') {
        delete alarm.suppression;
        this.appendAlarmEntry(alarm, 'UNSUPPRESS', body?.reason ?? '', now);
      } else if (method !== 'GET' || alarmMatch[2] !== undefined) {
        return undefined;
      }
      return { body: { data: alarm } };
    }

    if (method === 'GET' && path === '/api/v1/commands') {
      if (this.commandsDenied) {
        return {
          status: 403,
          body: { type: 'about:blank', title: 'Forbidden', status: 403, detail: 'Command access is forbidden.', code: 'FORBIDDEN' },
        };
      }
      const openOnly = query.get('openOnly') === 'true';
      const OPEN_STATUSES = new Set(['SUBMITTED', 'VALIDATING', 'AWAITING_APPROVAL', 'APPROVED', 'QUEUED', 'DISPATCHING', 'OUTCOME_UNKNOWN']);
      const list = openOnly ? this.commands.filter((cmd) => OPEN_STATUSES.has(String(cmd.status))) : this.commands;
      return { body: { data: list } };
    }
    if (method === 'POST' && path === '/api/v1/commands') {
      if (this.controlState.controlMode !== 'REMOTE_AUTO') return { status: 409, body: { status: 409, code: 'COMMAND_CONTROL_LOCKED', detail: 'Site control is not remote auto.' } };
      const point = this.assetModel.telemetryPoints.find((candidate: Json) => candidate.id === body?.commandPointId);
      if (this.controlState.assetLocks.some((lock: Json) => lock.assetId === body?.assetId && lock.lockMode !== 'UNLOCKED')) {
        return { status: 409, body: { status: 409, code: 'COMMAND_CONTROL_LOCKED', detail: 'Asset is locked.' } };
      }
      if (this.controlState.activeMaintenanceWindow && !['STOP', 'STOP_UNIT_SEQUENCE', 'RESET_FAULT'].includes(point?.sourceMetadata?.capability)) {
        return { status: 409, body: { status: 409, code: 'COMMAND_CONTROL_LOCKED', detail: 'Only stop and reset commands are permitted during the maintenance window.' } };
      }
      if (point && this.priorityLockedDeviceIds.has(point.reportingDeviceId)) {
        return { status: 409, body: { status: 409, code: 'DEVICE_PRIORITY_LOCKED', detail: 'Device is locked at a higher priority.' } };
      }
      if (HIGH_RISK.includes(point?.sourceMetadata?.capability) && this.stepUpFailureReason) {
        return {
          status: 428,
          body: {
            status: 428,
            code: 'STEP_UP_REQUIRED',
            detail: 'High-risk commands failed step-up verification.',
            reason: this.stepUpFailureReason,
          },
        };
      }
      return { status: 202, body: this.submitCommand(body!, now) };
    }
    const cancellation = path.match(/^\/api\/v1\/commands\/([^/]+)\/cancel$/);
    if (method === 'POST' && cancellation) {
      const command = this.commands.find((candidate) => candidate.commandId === cancellation[1]);
      if (!command || !['AWAITING_APPROVAL', 'QUEUED'].includes(command.status)) {
        return { status: 409, body: { status: 409, code: 'COMMAND_CANCEL_INVALID', detail: 'Only a pending or queued Command can be cancelled before dispatch begins.' } };
      }
      advance(command, 'CANCELLED', now);
      return { body: command };
    }
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/control-state`) return { body: this.controlState };
    if (method === 'PUT' && path === `/api/v1/sites/${SITE_ID}/control-mode`) return this.updateControlMode(body!, now);
    if (method === 'POST' && path === `/api/v1/sites/${SITE_ID}/control-shutdown`) return this.shutdownSite(body!, now);
    const lockMatch = path.match(/^\/api\/v1\/assets\/([^/]+)\/control-lock$/);
    if (method === 'PUT' && lockMatch) return this.updateControlLock(lockMatch[1], body!, now);
    const priorityLockMatch = path.match(new RegExp(`^/api/v1/sites/${SITE_ID}/devices/([^/]+)/priority-lock$`));
    if (priorityLockMatch) {
      if (!csrfToken) return { status: 403, body: { status: 403, code: 'CSRF_INVALID' } };
      const deviceId = priorityLockMatch[1];
      if (method === 'PUT') {
        const durationMinutes = typeof body?.durationMinutes === 'number' ? body.durationMinutes : 60;
        if (!String(body?.reason ?? '').trim() || durationMinutes < 5 || durationMinutes > 1440) {
          return { status: 400, body: { status: 400, code: 'CONTROL_EXIT_REQUEST_INVALID', detail: 'Invalid priority lock payload.' } };
        }
        const lockedUntil = new Date(Date.parse(now) + durationMinutes * 60_000).toISOString();
        const saved: Json = {
          deviceId,
          lockedPriority: body?.lockedPriority ?? 'MANUAL_OVERRIDE',
          commandSource: 'OPERATOR',
          lockedBy: MY_ID,
          lockedByName: principal.principal.displayName,
          lockedUntil,
          reason: String(body?.reason ?? '').trim(),
          updatedAt: now,
        };
        const currentLocks: Json[] = Array.isArray(this.controlState.devicePriorityLocks)
          ? this.controlState.devicePriorityLocks
          : [];
        this.controlState = {
          ...this.controlState,
          devicePriorityLocks: [...currentLocks.filter((lock) => lock.deviceId !== deviceId), saved],
        };
        this.priorityLockedDeviceIds.add(deviceId);
        return { body: saved };
      }
      if (method === 'DELETE') {
        const reason = String(body?.reason ?? query.get('reason') ?? '').trim();
        if (!reason) {
          return { status: 400, body: { status: 400, code: 'CONTROL_EXIT_REQUEST_INVALID', detail: 'Reason required.' } };
        }
        const currentLocks: Json[] = Array.isArray(this.controlState.devicePriorityLocks)
          ? this.controlState.devicePriorityLocks
          : [];
        const nextLocks = currentLocks.filter((lock) => lock.deviceId !== deviceId);
        const released = nextLocks.length !== currentLocks.length;
        this.controlState = { ...this.controlState, devicePriorityLocks: nextLocks };
        this.priorityLockedDeviceIds.delete(deviceId);
        return { body: { released, deviceId } };
      }
    }
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/control-alarms/dead-letters`) {
      return { body: { data: this.controlAlarmDeadLetters, meta: { requestId: 'e2e' } } };
    }
    const controlDlqReplay = path.match(new RegExp(`^/api/v1/sites/${SITE_ID}/control-alarms/dead-letters/([^/]+)/replay$`));
    if (method === 'POST' && controlDlqReplay) {
      if (!csrfToken) return { status: 403, body: { status: 403, code: 'CSRF_INVALID' } };
      const outboxId = controlDlqReplay[1];
      if (this.replayedControlAlarmDlqIds.has(outboxId)) {
        return { body: { replayed: false, outboxId } };
      }
      const idx = this.controlAlarmDeadLetters.findIndex((item) => item.outboxId === outboxId);
      if (idx === -1) return { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND' } };
      this.controlAlarmDeadLetters.splice(idx, 1);
      this.replayedControlAlarmDlqIds.add(outboxId);
      return { body: { replayed: true, outboxId } };
    }
    if (method === 'GET' && path === `/api/v1/sites/${SITE_ID}/optimization/staging-recommendations/latest`) {
      return this.staging ? { body: this.staging } : { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND', title: 'Resource not found' } };
    }
    const approval = path.match(/^\/api\/v1\/commands\/([^/]+)\/approve$/);
    if (method === 'POST' && approval) {
      const command = this.commands.find((candidate) => candidate.commandId === approval[1]);
      if (!command || command.status !== 'AWAITING_APPROVAL') return { status: 409, body: { status: 409, code: 'COMMAND_APPROVAL_INVALID', detail: 'The Command is not awaiting another approval.' } };
      if ((command.risk === 'HIGH' || command.risk === 'CRITICAL') && !this.stepUpFresh) {
        return { status: 428, body: { status: 428, code: 'STEP_UP_REQUIRED', detail: 'This high-risk Command approval requires recent multi-factor authentication.' } };
      }
      command.approvalCount += 1;
      advance(command, 'APPROVED', now);
      advance(command, 'SUCCEEDED', now);
      return { body: command };
    }

    const sitePrefix = `/api/v1/sites/${SITE_ID}/work-orders`;
    if (method === 'GET' && path === sitePrefix) {
      const items = this.workOrders.filter((order) =>
        (!query.get('status') || order.status === query.get('status'))
        && (!query.get('assigneeId') || order.assigneeId === query.get('assigneeId'))
        && (!query.get('sourceDomain') || order.sourceReferences.some((source: Json) =>
          source.domain === query.get('sourceDomain') && source.resourceId === query.get('sourceRef'))));
      return { body: { schemaVersion: 1, items, nextCursor: null, hasMore: false } };
    }
    if (method === 'POST' && path === sitePrefix) {
      const order = {
        schemaVersion: 1, workOrderId: `01a10000-0000-7000-8000-${String(this.workOrders.length).padStart(12, '0')}`,
        tenantId: principal.context.tenantId, siteId: SITE_ID, title: body?.title, description: body?.description,
        priority: body?.priority, status: 'OPEN', sourceReferences: body?.sourceReferences ?? [],
        tasks: { total: 0, completed: 0, blocked: 0 }, noteCount: 0, attachmentCount: 0, completionEvidence: [],
        version: 1, createdAt: now, updatedAt: now,
        timeline: [{ operation: 'CREATE', toStatus: 'OPEN', reason: 'WORK_ORDER_CREATED', actorType: 'PRINCIPAL', actorId: MY_ID, occurredAt: now, version: 1 }],
      };
      this.workOrders.push(order);
      return { status: 201, body: order };
    }
    const orderMatch = path.match(new RegExp(`^${sitePrefix}/([^/:]+)(?::([a-z]+))?$`));
    if (orderMatch) {
      const order = this.workOrders.find((candidate) => candidate.workOrderId === orderMatch[1]);
      if (!order) return { status: 404, body: { status: 404, code: 'RESOURCE_NOT_FOUND' } };
      if (method === 'GET') return { body: order };
      const operation = orderMatch[2];
      if (operation === 'assign') {
        order.assigneeId = body?.assigneeId ?? undefined;
        this.appendOrderEntry(order, 'ASSIGN', order.status, body?.reason, now);
        return { body: order };
      }
      const next = ({ start: 'IN_PROGRESS', block: 'BLOCKED', resume: 'IN_PROGRESS', complete: 'COMPLETED', cancel: 'CANCELLED', reopen: 'OPEN' } as Record<string, string>)[operation ?? ''];
      if (!next) return undefined;
      if (operation === 'complete') order.completionEvidence = body?.completionEvidence ?? [];
      this.appendOrderEntry(order, operation!.toUpperCase(), next, body?.reason, now);
      order.status = next;
      return { body: order };
    }
    return undefined;
  }

  private autoControl(method: string, path: string, body: Json | null, now: string): { status?: number; body: unknown } | undefined {
    const leasePath = `/api/v1/sites/${SITE_ID}/optimization/auto-control-lease`;
    const revokePath = `${leasePath}/revoke`;
    const monitorsPath = `/api/v1/sites/${SITE_ID}/optimization/execution-monitors`;
    if (path !== leasePath && path !== revokePath && path !== monitorsPath) return undefined;

    const refuse = (status: number, code: string, detail: string, reason?: string) => ({
      status,
      body: {
        type: 'about:blank',
        title: code,
        status,
        detail,
        instance: path,
        code,
        ...(reason ? { reason } : {}),
        traceId: '0'.repeat(32),
        retryable: false,
      },
    });

    const activePrincipal = this.principalOverride ?? principal;
    const caps = new Set<string>(activePrincipal.authorization?.capabilities ?? []);

    if (method === 'GET' && path === leasePath) {
      if (!caps.has('site.read')) return refuse(403, 'FORBIDDEN', 'site.read required.');
      const active = this.autoControlLeaseState.activeLease;
      if (active && Date.parse(active.expiresAt) <= Date.parse(now)) {
        const expired = { ...active, status: 'EXPIRED', updatedAt: now };
        this.autoControlLeaseState = {
          ...this.autoControlLeaseState,
          confirmationMode: 'MANUAL_CONFIRM',
          activeLease: null,
          latestLease: expired,
        };
      }
      return { body: this.autoControlLeaseState };
    }

    if (method === 'GET' && path === monitorsPath) {
      if (!caps.has('site.read')) return refuse(403, 'FORBIDDEN', 'site.read required.');
      return {
        body: {
          tenantId: principal.context.tenantId,
          siteId: SITE_ID,
          items: this.optimizationExecutionMonitors,
        },
      };
    }

    if (method === 'PUT' && path === leasePath) {
      if (!caps.has('schedule.manage')) {
        return refuse(403, 'CONTROL_EXIT_FORBIDDEN', 'Schedule manage authorization is required to arm automatic control leases.');
      }
      if (this.stepUpFailureReason) {
        return refuse(428, 'STEP_UP_REQUIRED', 'Arming an automatic control lease failed step-up verification.', this.stepUpFailureReason);
      }
      if (!/^\d{6}$/.test(body?.verificationCode ?? '')) {
        return refuse(428, 'STEP_UP_REQUIRED', 'Arming an automatic control lease requires a 6-digit verificationCode.');
      }
      const expiresInHours = Number(body?.expiresInHours ?? 0);
      const executionMode = body?.executionMode ?? 'CLOSED_LOOP';
      const supplyMin = Number(body?.supplyTempMinC);
      const supplyMax = Number(body?.supplyTempMaxC);
      const maxStep = Number(body?.maxSetpointStepC ?? 1.0);
      const deadbandC = Number(body?.deadbandC ?? 0.2);
      const zoneMax = Number(body?.zoneTempMaxC ?? 26.0);
      const minChillers = Number(body?.minRunningChillers ?? 1);
      const maxPerHour = Number(body?.maxCommandsPerHour ?? 2);
      const allowedCaps: string[] = Array.isArray(body?.allowedCapabilities) ? body.allowedCapabilities : [];
      const reason = String(body?.reason ?? '').trim();

      const optNum = (key: string): number | undefined => {
        const rawVal = body?.[key];
        if (rawVal === undefined || rawVal === null) return undefined;
        return Number(rawVal);
      };
      const pumpFreqMinHz = optNum('pumpFreqMinHz');
      const pumpFreqMaxHz = optNum('pumpFreqMaxHz');
      const maxFreqStepHz = optNum('maxFreqStepHz');
      const freqDeadbandHz = optNum('freqDeadbandHz');
      const fanSpeedMinPct = optNum('fanSpeedMinPct');
      const fanSpeedMaxPct = optNum('fanSpeedMaxPct');
      const maxFanStepPct = optNum('maxFanStepPct');
      const fanDeadbandPct = optNum('fanDeadbandPct');

      const optionalBoundsValid =
        (pumpFreqMinHz === undefined || (Number.isFinite(pumpFreqMinHz) && pumpFreqMinHz >= 20 && pumpFreqMinHz <= 50))
        && (pumpFreqMaxHz === undefined || (Number.isFinite(pumpFreqMaxHz) && pumpFreqMaxHz >= 25 && pumpFreqMaxHz <= 60))
        && (pumpFreqMinHz === undefined || pumpFreqMaxHz === undefined || pumpFreqMinHz <= pumpFreqMaxHz)
        && (maxFreqStepHz === undefined || (Number.isFinite(maxFreqStepHz) && maxFreqStepHz > 0 && maxFreqStepHz <= 10))
        && (freqDeadbandHz === undefined || (Number.isFinite(freqDeadbandHz) && freqDeadbandHz >= 0.1 && freqDeadbandHz <= 5))
        && (fanSpeedMinPct === undefined || (Number.isFinite(fanSpeedMinPct) && fanSpeedMinPct >= 15 && fanSpeedMinPct <= 100))
        && (fanSpeedMaxPct === undefined || (Number.isFinite(fanSpeedMaxPct) && fanSpeedMaxPct >= 20 && fanSpeedMaxPct <= 100))
        && (fanSpeedMinPct === undefined || fanSpeedMaxPct === undefined || fanSpeedMinPct <= fanSpeedMaxPct)
        && (maxFanStepPct === undefined || (Number.isFinite(maxFanStepPct) && maxFanStepPct > 0 && maxFanStepPct <= 25))
        && (fanDeadbandPct === undefined || (Number.isFinite(fanDeadbandPct) && fanDeadbandPct >= 0.5 && fanDeadbandPct <= 15));

      const valid =
        (executionMode === 'CLOSED_LOOP' || executionMode === 'SHADOW')
        && Number.isInteger(expiresInHours) && expiresInHours >= 1 && expiresInHours <= 24
        && allowedCaps.length >= 1
        && Number.isFinite(supplyMin) && supplyMin >= 5 && supplyMin <= 20
        && Number.isFinite(supplyMax) && supplyMax >= supplyMin && supplyMax <= 25
        && Number.isFinite(maxStep) && maxStep > 0 && maxStep <= 2
        && Number.isFinite(deadbandC) && deadbandC >= 0.05 && deadbandC <= 2
        && Number.isFinite(zoneMax) && zoneMax >= 18 && zoneMax <= 32
        && Number.isInteger(minChillers) && minChillers >= 0
        && Number.isInteger(maxPerHour) && maxPerHour >= 1 && maxPerHour <= 6
        && optionalBoundsValid
        && reason.length >= 1 && reason.length <= 1000;
      if (!valid) {
        return refuse(400, 'REGISTRY_MUTATION_INVALID', 'The auto control lease payload is invalid.');
      }

      const currentActive = this.autoControlLeaseState.activeLease;
      if (currentActive && body?.expectedRevision !== undefined && body.expectedRevision !== currentActive.revision) {
        return refuse(409, 'REGISTRY_REVISION_CONFLICT', 'The expected auto control lease revision is stale.');
      }

      const expiresAt = new Date(Date.parse(now) + expiresInHours * 3_600_000).toISOString();
      const lease: Json = {
        id: `01990000-8800-7000-8000-${String(this.writes.length + 1).padStart(12, '0')}`,
        tenantId: principal.context.tenantId,
        siteId: SITE_ID,
        status: 'ACTIVE',
        executionMode,
        armedBy: activePrincipal.principalId,
        armedAt: now,
        expiresAt,
        allowedCapabilities: allowedCaps,
        maxSetpointStepC: maxStep,
        deadbandC,
        supplyTempMinC: supplyMin,
        supplyTempMaxC: supplyMax,
        zoneTempMaxC: zoneMax,
        minRunningChillers: minChillers,
        maxCommandsPerHour: maxPerHour,
        ...(pumpFreqMinHz !== undefined ? { pumpFreqMinHz } : {}),
        ...(pumpFreqMaxHz !== undefined ? { pumpFreqMaxHz } : {}),
        ...(maxFreqStepHz !== undefined ? { maxFreqStepHz } : {}),
        ...(freqDeadbandHz !== undefined ? { freqDeadbandHz } : {}),
        ...(fanSpeedMinPct !== undefined ? { fanSpeedMinPct } : {}),
        ...(fanSpeedMaxPct !== undefined ? { fanSpeedMaxPct } : {}),
        ...(maxFanStepPct !== undefined ? { maxFanStepPct } : {}),
        ...(fanDeadbandPct !== undefined ? { fanDeadbandPct } : {}),
        revision: currentActive ? Number(currentActive.revision) + 1 : 1,
        createdAt: now,
        updatedAt: now,
      };
      this.autoControlLeaseState = {
        tenantId: principal.context.tenantId,
        siteId: SITE_ID,
        confirmationMode: 'AUTO_WITH_LEASE',
        activeLease: lease,
        latestLease: lease,
      };
      return { body: this.autoControlLeaseState };
    }

    if (method === 'POST' && path === revokePath) {
      if (!caps.has('schedule.manage')) {
        return refuse(403, 'CONTROL_EXIT_FORBIDDEN', 'Schedule manage authorization is required to revoke automatic control leases.');
      }
      const reason = String(body?.reason ?? '').trim();
      if (!reason || reason.length > 1000) {
        return refuse(400, 'AUTO_CONTROL_LEASE_REQUEST_INVALID', 'reason is required.');
      }
      const currentActive = this.autoControlLeaseState.activeLease;
      if (!currentActive) {
        return refuse(404, 'RESOURCE_NOT_FOUND', 'No active auto control lease to revoke.');
      }
      if (body?.expectedRevision !== undefined && body.expectedRevision !== currentActive.revision) {
        return refuse(409, 'REGISTRY_REVISION_CONFLICT', 'The expected auto control lease revision is stale.');
      }
      const revoked: Json = {
        ...currentActive,
        status: 'REVOKED',
        tripReason: reason,
        revision: currentActive.revision + 1,
        updatedAt: now,
      };
      this.autoControlLeaseState = {
        tenantId: principal.context.tenantId,
        siteId: SITE_ID,
        confirmationMode: 'MANUAL_CONFIRM',
        activeLease: null,
        latestLease: revoked,
      };
      return { body: this.autoControlLeaseState };
    }

    return undefined;
  }

  private appendAlarmEntry(alarm: Json, operation: string, reason: string, now: string) {
    alarm.version += 1;
    alarm.timeline.push({ operation, condition: alarm.condition, reason, actorType: 'PRINCIPAL', actorId: MY_ID, currentSeverity: alarm.currentSeverity, occurredAt: now, version: alarm.version });
  }

  private appendOrderEntry(order: Json, operation: string, toStatus: string, reason: string | undefined, now: string) {
    order.version += 1;
    order.updatedAt = now;
    order.timeline.push({ operation, toStatus, reason: reason ?? '', actorType: 'PRINCIPAL', actorId: MY_ID, occurredAt: now, version: order.version });
  }

  seedGatewayCredentials(gatewayId: string, options: { revoked?: boolean; records: Json[] }) {
    this.gatewayCredentialsState.set(gatewayId, {
      revoked: Boolean(options.revoked),
      enrollmentSeq: 0,
      certSeq: options.records.length,
      records: options.records.map((record) => ({ ...record })),
    });
  }

  issueGatewayCertificate(
    gatewayId: string,
    options?: { serialNumber?: string; fingerprintSha256?: string; validDays?: number },
  ): Json {
    const now = new Date().toISOString();
    const state = this.getOrInitGatewayCredentialState(gatewayId, now);
    state.certSeq += 1;
    const seqHex = String(state.certSeq).padStart(12, '0');
    const validDays = options?.validDays ?? 90;
    const record: Json = {
      id: `0193f100-0000-7000-8000-${seqHex}`,
      gatewayId,
      fingerprintSha256: options?.fingerprintSha256
        ?? `${String(state.certSeq).padStart(8, '0')}a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c`,
      serialNumber: options?.serialNumber ?? `1a2b3c4d5e6f${state.certSeq.toString(16).padStart(4, '0')}`,
      status: 'ACTIVE',
      validFrom: now,
      validUntil: new Date(Date.parse(now) + validDays * DAY_MS).toISOString(),
      revokedAt: null,
      revocationReason: null,
      createdAt: now,
    };
    state.records.unshift(record);
    return record;
  }

  private getOrInitGatewayCredentialState(
    gatewayId: string,
    now: string,
  ): { revoked: boolean; enrollmentSeq: number; certSeq: number; records: Json[] } {
    const existing = this.gatewayCredentialsState.get(gatewayId);
    if (existing) return existing;
    const created: { revoked: boolean; enrollmentSeq: number; certSeq: number; records: Json[] } = {
      revoked: false,
      enrollmentSeq: 0,
      certSeq: 1,
      records: [
        {
          id: '0193f100-0000-7000-8000-000000000001',
          gatewayId,
          fingerprintSha256: '00000001a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c',
          serialNumber: '1a2b3c4d5e6f7a8b',
          status: 'ACTIVE',
          validFrom: new Date(Date.parse(now) - 7 * DAY_MS).toISOString(),
          validUntil: new Date(Date.parse(now) + 83 * DAY_MS).toISOString(),
          revokedAt: null,
          revocationReason: null,
          createdAt: new Date(Date.parse(now) - 7 * DAY_MS).toISOString(),
        },
      ],
    };
    this.gatewayCredentialsState.set(gatewayId, created);
    return created;
  }

  private gatewayCredentials(
    method: string,
    path: string,
    body: Json | null,
    csrfToken: string | undefined,
    now: string,
  ): { status?: number; body: unknown } | undefined {
    const certRevokeMatch = path.match(/^\/api\/v1\/gateways\/([^/]+)\/credentials\/([^/]+)\/revoke$/);
    const match = certRevokeMatch
      ? null
      : path.match(/^\/api\/v1\/gateways\/([^/]+)\/(credential|credentials|enrollment-code|rotate|revoke)$/);
    if (!certRevokeMatch && !match) return undefined;

    const gatewayId = decodeURIComponent((certRevokeMatch ? certRevokeMatch[1] : match![1])!);
    const refuse = (status: number, code: string, detail: string) => ({
      status,
      body: { type: 'about:blank', title: detail, status, detail, instance: path, code, traceId: '0'.repeat(32), retryable: false },
    });

    const gatewayDevice = (this.assetModel.devices as Json[]).find((d) => d.id === gatewayId && d.deviceType === 'GATEWAY');
    if (!gatewayDevice) return refuse(404, 'GATEWAY_NOT_FOUND', 'Gateway not found');

    const activePrincipal = this.principalOverride ?? principal;
    const caps = new Set<string>(activePrincipal.authorization?.capabilities ?? []);
    if (method === 'GET' && !caps.has('device.read')) {
      return refuse(403, 'CREDENTIAL_FORBIDDEN', 'device.read required');
    }
    if (method === 'POST') {
      if (!caps.has('device.write')) {
        return refuse(403, 'CREDENTIAL_FORBIDDEN', 'device.write required');
      }
      if (!csrfToken) {
        return refuse(403, 'CSRF_INVALID', 'CSRF token required');
      }
    }

    const state = this.getOrInitGatewayCredentialState(gatewayId, now);

    if (certRevokeMatch && method === 'POST') {
      const credentialId = decodeURIComponent(certRevokeMatch[2]!);
      const targetIndex = state.records.findIndex((record) => record.id === credentialId);
      if (targetIndex < 0) return refuse(404, 'GATEWAY_NOT_FOUND', 'Gateway certificate not found');
      let trimmedReason: string | null = null;
      if (body?.reason !== undefined && body.reason !== null) {
        if (typeof body.reason !== 'string') {
          return refuse(400, 'ENROLLMENT_REJECTED', 'Invalid revocation reason');
        }
        const candidate = body.reason.trim();
        if (!candidate || candidate.length > 512) {
          return refuse(400, 'ENROLLMENT_REJECTED', 'Revocation reason must be 1..512 characters');
        }
        trimmedReason = candidate;
      }
      const current = state.records[targetIndex]!;
      if (current.status === 'ACTIVE') {
        state.records[targetIndex] = {
          ...current,
          status: 'REVOKED',
          revokedAt: now,
          revocationReason: trimmedReason,
        };
      }
      return { body: state.records[targetIndex] };
    }

    const action = match?.[2];
    if (method === 'GET' && action === 'credential') {
      if (state.revoked) return { body: { status: 'REVOKED' } };
      const activeRecords = state.records.filter((record) => record.status === 'ACTIVE');
      if (activeRecords.length === 0) return { body: { status: 'NOT_ENROLLED' } };
      const maxExpiryMs = Math.max(...activeRecords.map((record) => Date.parse(record.validUntil)));
      const expiresAt = new Date(maxExpiryMs).toISOString();
      const nowMs = Date.parse(now);
      const status = maxExpiryMs <= nowMs
        ? 'EXPIRED'
        : maxExpiryMs < nowMs + 14 * DAY_MS
          ? 'EXPIRING'
          : 'ACTIVE';
      return { body: { status, expiresAt } };
    }

    if (method === 'GET' && action === 'credentials') {
      return { body: { items: state.records } };
    }

    if (method === 'POST' && action === 'enrollment-code') {
      if (state.revoked) return refuse(409, 'GATEWAY_REVOKED', 'Gateway identity has been revoked.');
      state.enrollmentSeq += 1;
      const enrollmentCode = `${String(state.enrollmentSeq).padStart(4, '0')}${'A'.repeat(39)}`;
      return { body: { enrollmentCode, expiresAt: new Date(Date.parse(now) + DAY_MS).toISOString() } };
    }

    if (method === 'POST' && action === 'rotate') {
      state.revoked = false;
      state.enrollmentSeq += 1;
      const enrollmentCode = `${String(state.enrollmentSeq).padStart(4, '0')}${'R'.repeat(39)}`;
      return { body: { enrollmentCode, expiresAt: new Date(Date.parse(now) + DAY_MS).toISOString() } };
    }

    if (method === 'POST' && action === 'revoke') {
      state.revoked = true;
      state.records = state.records.map((record) => (
        record.status === 'ACTIVE'
          ? { ...record, status: 'REVOKED', revokedAt: now }
          : record
      ));
      return { body: { status: 'REVOKED' } };
    }

    return undefined;
  }

  seedGatewayQuarantine(gatewayId: string, records: Json[]) {
    this.gatewayQuarantineState.set(gatewayId, records.map((record) => ({ ...record })));
  }

  seedGatewayPacketCapture(gatewayId: string, snapshot: Json) {
    this.gatewayPacketCaptureState.set(gatewayId, {
      ...snapshot,
      items: Array.isArray(snapshot.items) ? snapshot.items.map((item: Json) => ({ ...item })) : [],
    });
  }

  private getOrInitGatewayQuarantine(gatewayId: string, now: string): Json[] {
    const existing = this.gatewayQuarantineState.get(gatewayId);
    if (existing) return existing;
    const created: Json[] = [
      {
        id: '0193f200-0000-7000-8000-000000000001',
        gatewayId,
        topic: 'devices/eg8200-commercial-001/telemetry/chiller-01',
        reasonCode: 'MESSAGE_INVALID',
        detail: '报文载荷缺少必填字段 sampledAt',
        payloadSha256: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
        payloadBytes: 86,
        payloadPreview: '{"deviceCode":"CHILLER-01","points":{"chw_supply_temp":7.4,"active_power":198.6}}',
        payloadEncoding: 'utf8',
        payloadTruncated: false,
        occurrenceCount: 4,
        receivedAt: new Date(Date.parse(now) - 18 * 60_000).toISOString(),
        lastSeenAt: new Date(Date.parse(now) - 2 * 60_000).toISOString(),
      },
      {
        id: '0193f200-0000-7000-8000-000000000002',
        gatewayId,
        topic: 'devices/eg8200-commercial-001/telemetry/meter-total',
        reasonCode: 'GATEWAY_CREDENTIAL_INACTIVE',
        detail: '网关客户端证书已吊销，当前上行报文已拒绝入库',
        payloadSha256: 'b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90ab',
        payloadBytes: 34,
        payloadPreview: '7b22746f706963223a2274656c656d65747279222c2276616c7565223a3431322e357d',
        payloadEncoding: 'hex',
        payloadTruncated: false,
        occurrenceCount: 12,
        receivedAt: new Date(Date.parse(now) - 45 * 60_000).toISOString(),
        lastSeenAt: new Date(Date.parse(now) - 8 * 60_000).toISOString(),
      },
    ];
    this.gatewayQuarantineState.set(gatewayId, created);
    return created;
  }

  private getOrInitGatewayPacketCapture(gatewayId: string): Json {
    const existing = this.gatewayPacketCaptureState.get(gatewayId);
    if (existing) return existing;
    const created: Json = {
      gatewayId,
      active: false,
      maxPackets: 200,
      droppedCount: 0,
      items: [],
    };
    this.gatewayPacketCaptureState.set(gatewayId, created);
    return created;
  }

  private gatewayWaveformAndRemoteDiagnostics(
    method: string,
    path: string,
    query: URLSearchParams,
    body: Json | null,
    csrfToken: string | undefined,
    now: string,
  ): { status?: number; body: unknown } | undefined {
    const match = path.match(/^\/api\/v1\/gateways\/([^/]+)\/(waveform-rules(?:\/([^/]+))?|waveform-captures(?:\/([^/]+))?|waveform-captures:trigger|diagnostics\/logs:pull|diagnostics\/host-metrics)$/);
    if (!match) return undefined;

    const gatewayId = decodeURIComponent(match[1]!);
    const tail = match[2]!;
    const subId = match[3] ? decodeURIComponent(match[3]) : match[4] ? decodeURIComponent(match[4]) : '';
    const refuse = (status: number, code: string, detail: string) => ({
      status,
      body: { type: 'about:blank', title: detail, status, detail, instance: path, code, traceId: '0'.repeat(32), retryable: false },
    });

    const gatewayDevice = (this.assetModel.devices as Json[]).find((d) => d.id === gatewayId && d.deviceType === 'GATEWAY');
    if (!gatewayDevice) return refuse(404, 'GATEWAY_NOT_FOUND', 'Gateway not found');

    const activePrincipal = this.principalOverride ?? principal;
    const caps = new Set<string>(activePrincipal.authorization?.capabilities ?? []);
    if (method === 'GET' && !caps.has('device.read')) {
      return refuse(403, 'CREDENTIAL_FORBIDDEN', 'device.read required');
    }
    if (method !== 'GET') {
      if (!caps.has('device.write')) {
        return refuse(403, 'CREDENTIAL_FORBIDDEN', 'device.write required');
      }
      if (!csrfToken) {
        return refuse(403, 'CSRF_INVALID', 'CSRF token required');
      }
    }

    const ensureRules = (): Json[] => {
      let rules = this.gatewayWaveformRules.get(gatewayId);
      if (!rules) {
        rules = [
          {
            id: '0194f000-9100-7000-8000-000000000001',
            tenantId: activePrincipal.principal?.tenantId ?? '018f3d00-0000-7000-8000-000000000001',
            siteId: SITE_ID,
            gatewayId,
            ruleName: '冷冻水供温突变监测',
            enabled: true,
            deviceCode: 'chiller-01',
            pointCode: 'chw_supply_temp',
            triggerType: 'THRESHOLD_HIGH',
            thresholdValue: 11.5,
            deltaWindowSeconds: 5,
            preSeconds: 30,
            postSeconds: 60,
            sampleRateHz: 1,
            pointCodes: ['chiller-01.chw_supply_temp', 'chiller-01.compressor_current'],
            cooldownSeconds: 120,
            updatedBy: 'operator-1',
            createdAt: now,
            updatedAt: now,
          },
        ];
        this.gatewayWaveformRules.set(gatewayId, rules);
      }
      return rules;
    };

    const ensureCaptures = (): Json[] => {
      let capsList = this.gatewayWaveformCaptures.get(gatewayId);
      if (!capsList) {
        const t0 = Date.parse(now) - 20_000;
        const samples = Array.from({ length: 12 }, (_, idx) => ({
          sampledAtMs: t0 + idx * 1000,
          values: {
            'chiller-01.chw_supply_temp': Number((7.2 + (idx >= 5 ? (idx - 4) * 0.85 : idx * 0.05)).toFixed(2)),
            'chiller-01.compressor_current': Number((182 + (idx >= 5 ? (idx - 4) * 14.5 : idx * 0.6)).toFixed(1)),
          },
        }));
        capsList = [
          {
            captureId: '0194f000-9200-7000-8000-000000000001',
            tenantId: activePrincipal.principal?.tenantId ?? '018f3d00-0000-7000-8000-000000000001',
            siteId: SITE_ID,
            gatewayId,
            ruleId: '0194f000-9100-7000-8000-000000000001',
            triggerSource: 'AUTO_RULE',
            triggerReason: '冷冻水供温突变监测 触发高限阈值 (12.30 >= 11.50)',
            status: 'COMPLETED',
            triggeredAt: new Date(t0 + 5000).toISOString(),
            windowStartAt: new Date(t0).toISOString(),
            windowEndAt: new Date(t0 + 11_000).toISOString(),
            sampleRateHz: 1,
            sampleCount: samples.length,
            samples,
            requestedBy: 'edge-rule:chw_supply_temp',
            createdAt: now,
            completedAt: now,
          },
        ];
        this.gatewayWaveformCaptures.set(gatewayId, capsList);
      }
      return capsList;
    };

    if (tail === 'waveform-rules' && method === 'GET') {
      return { body: { gatewayId, items: ensureRules() } };
    }
    if (tail === 'waveform-rules' && method === 'POST') {
      const rules = ensureRules();
      const created: Json = {
        id: `0194f000-9100-7000-8000-${String(rules.length + 10).padStart(12, '0')}`,
        tenantId: activePrincipal.principal?.tenantId ?? '018f3d00-0000-7000-8000-000000000001',
        siteId: SITE_ID,
        gatewayId,
        ruleName: String(body?.ruleName ?? '新触发规则'),
        enabled: body?.enabled !== false,
        deviceCode: String(body?.deviceCode ?? 'chiller-01'),
        pointCode: String(body?.pointCode ?? 'compressor_current'),
        triggerType: String(body?.triggerType ?? 'DELTA_JUMP'),
        thresholdValue: Number(body?.thresholdValue ?? 20),
        deltaWindowSeconds: Number(body?.deltaWindowSeconds ?? 5),
        preSeconds: Number(body?.preSeconds ?? 30),
        postSeconds: Number(body?.postSeconds ?? 60),
        sampleRateHz: Number(body?.sampleRateHz ?? 1),
        pointCodes: Array.isArray(body?.pointCodes) ? body.pointCodes : ['chiller-01.compressor_current'],
        cooldownSeconds: Number(body?.cooldownSeconds ?? 120),
        updatedBy: 'operator-1',
        createdAt: now,
        updatedAt: now,
      };
      rules.unshift(created);
      return { status: 201, body: created };
    }
    if (tail.startsWith('waveform-rules/') && method === 'PUT') {
      const rules = ensureRules();
      const idx = rules.findIndex((r) => r.id === subId);
      if (idx < 0) return refuse(404, 'RESOURCE_NOT_FOUND', 'rule not found');
      const updated = { ...rules[idx], ...body, updatedAt: now };
      rules[idx] = updated;
      return { body: updated };
    }
    if (tail.startsWith('waveform-rules/') && method === 'DELETE') {
      const rules = ensureRules();
      const next = rules.filter((r) => r.id !== subId);
      this.gatewayWaveformRules.set(gatewayId, next);
      return { body: { deleted: true } };
    }
    if (tail === 'waveform-captures' && method === 'GET') {
      const limit = Number(query.get('limit') ?? '20');
      const list = ensureCaptures().slice(0, Number.isFinite(limit) && limit > 0 ? limit : 20);
      return { body: { gatewayId, items: list } };
    }
    if (tail.startsWith('waveform-captures/') && method === 'GET') {
      const found = ensureCaptures().find((c) => c.captureId === subId);
      if (!found) return refuse(404, 'RESOURCE_NOT_FOUND', 'capture not found');
      return { body: found };
    }
    if (tail === 'waveform-captures:trigger' && method === 'POST') {
      const capsList = ensureCaptures();
      const baseSamples = (capsList[0]?.samples as Json[]) ?? [];
      const created: Json = {
        captureId: `0194f000-9200-7000-8000-${String(capsList.length + 20).padStart(12, '0')}`,
        tenantId: activePrincipal.principal?.tenantId ?? '018f3d00-0000-7000-8000-000000000001',
        siteId: SITE_ID,
        gatewayId,
        triggerSource: 'MANUAL',
        triggerReason: String(body?.triggerReason ?? '手动抓拍瞬态波形'),
        status: 'COMPLETED',
        triggeredAt: now,
        windowStartAt: now,
        windowEndAt: now,
        sampleRateHz: Number(body?.sampleRateHz ?? 1),
        sampleCount: baseSamples.length,
        samples: baseSamples,
        requestedBy: activePrincipal.principal?.id ?? 'operator-1',
        createdAt: now,
        completedAt: now,
      };
      capsList.unshift(created);
      return { status: 201, body: created };
    }
    if (tail === 'diagnostics/logs:pull' && method === 'POST') {
      const content = `${now} level=INFO gateway=${gatewayId} rs485_poll_ok
${now} level=WARN header Authorization: Bearer [REDACTED] redacted_token=[REDACTED]
`;
      return {
        body: {
          requestId: '0194f000-8800-7000-8000-000000000099',
          gatewayId,
          status: 'SUCCEEDED',
          content,
          returnedBytes: content.length,
          redactedCount: 2,
          truncated: false,
          collectedAt: now,
        },
      };
    }
    if (tail === 'diagnostics/host-metrics' && method === 'GET') {
      const record: Json = this.gatewayHostMetricsState.get(gatewayId) ?? {
        id: '0194f000-9300-7000-8000-000000000001',
        gatewayId,
        collectedAt: now,
        cpuPercent: 18.4,
        memoryUsedPercent: 42.1,
        diskUsedPercent: 27.5,
        uptimeSeconds: 86420,
        rs485TxFrames: 42500,
        rs485RxErrors: 3,
        rs485ErrorRatePpm: 70.6,
        mqttRttMs: 21.8,
        mqttTlsVersion: 'TLSv1.3',
        mqttReconnectCount: 1,
        activeRingPoints: 24,
        ringBufferBytes: 518144,
      };
      return { body: { gatewayId, latest: record, history: [record] } };
    }
    return undefined;
  }

  private gatewayDiagnostics(
    method: string,
    path: string,
    query: URLSearchParams,
    body: Json | null,
    csrfToken: string | undefined,
    now: string,
  ): { status?: number; body: unknown } | undefined {
    const match = path.match(/^\/api\/v1\/gateways\/([^/]+)\/(quarantine|packet-capture|packet-capture\/start|packet-capture\/stop)$/);
    if (!match) return undefined;

    const gatewayId = decodeURIComponent(match[1]!);
    const action = match[2]!;
    const refuse = (status: number, code: string, detail: string) => ({
      status,
      body: { type: 'about:blank', title: detail, status, detail, instance: path, code, traceId: '0'.repeat(32), retryable: false },
    });

    const gatewayDevice = (this.assetModel.devices as Json[]).find((d) => d.id === gatewayId && d.deviceType === 'GATEWAY');
    if (!gatewayDevice) return refuse(404, 'GATEWAY_NOT_FOUND', 'Gateway not found');

    const activePrincipal = this.principalOverride ?? principal;
    const caps = new Set<string>(activePrincipal.authorization?.capabilities ?? []);
    if (method === 'GET' && !caps.has('device.read')) {
      return refuse(403, 'CREDENTIAL_FORBIDDEN', 'device.read required');
    }
    if (method === 'POST') {
      if (!caps.has('device.write')) {
        return refuse(403, 'CREDENTIAL_FORBIDDEN', 'device.write required');
      }
      if (!csrfToken) {
        return refuse(403, 'CSRF_INVALID', 'CSRF token required');
      }
    }

    if (method === 'GET' && action === 'quarantine') {
      const requestedLimit = Number(query.get('limit') ?? '20');
      const limit = Number.isInteger(requestedLimit) && requestedLimit >= 1 && requestedLimit <= 50 ? requestedLimit : 20;
      const items = this.getOrInitGatewayQuarantine(gatewayId, now).slice(0, limit);
      return { body: { items } };
    }

    if (method === 'GET' && action === 'packet-capture') {
      return { body: this.getOrInitGatewayPacketCapture(gatewayId) };
    }

    if (method === 'POST' && action === 'packet-capture/start') {
      const durationSeconds = body?.durationSeconds === undefined ? 300 : Number(body.durationSeconds);
      if (!Number.isInteger(durationSeconds) || durationSeconds < 30 || durationSeconds > 900) {
        return refuse(400, 'PACKET_CAPTURE_REQUEST_INVALID', 'durationSeconds must be an integer between 30 and 900');
      }
      const nextState: Json = {
        gatewayId,
        active: true,
        startedAt: now,
        expiresAt: new Date(Date.parse(now) + durationSeconds * 1000).toISOString(),
        durationSeconds,
        maxPackets: 200,
        droppedCount: 0,
        items: [
          {
            sequence: 1,
            capturedAt: new Date(Date.parse(now) - 3_000).toISOString(),
            direction: 'UPLINK',
            channel: 'TELEMETRY',
            topic: 'devices/eg8200-commercial-001/telemetry/chiller-01',
            traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
            payloadBytes: 128,
            payloadSha256: 'c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90abcd',
            payloadPreview: '{"schemaVersion":2,"points":{"chw_supply_temp":7.1,"active_power":184.2}}',
            payloadEncoding: 'utf8',
            payloadTruncated: false,
          },
          {
            sequence: 2,
            capturedAt: new Date(Date.parse(now) - 2_000).toISOString(),
            direction: 'DOWNLINK',
            channel: 'COMMAND',
            topic: 'devices/eg8200-commercial-001/commands/request',
            traceId: '8a1f2c3d4e5f60718293a4b5c6d7e8f9',
            payloadBytes: 112,
            payloadSha256: 'd4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90abcdef',
            payloadPreview: '{"capability":"SET_CHW_TEMP","parameters":{"targetTempC":7.5}}',
            payloadEncoding: 'utf8',
            payloadTruncated: false,
          },
          {
            sequence: 3,
            capturedAt: new Date(Date.parse(now) - 1_000).toISOString(),
            direction: 'UPLINK',
            channel: 'QUARANTINE',
            topic: 'devices/eg8200-commercial-001/telemetry/unknown-point',
            payloadBytes: 54,
            payloadSha256: 'e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90abcdef01',
            payloadPreview: '{"pointCode":"legacy_aux_pressure","value":0.42}',
            payloadEncoding: 'utf8',
            payloadTruncated: false,
          },
        ],
      };
      this.gatewayPacketCaptureState.set(gatewayId, nextState);
      return { body: nextState };
    }

    if (method === 'POST' && action === 'packet-capture/stop') {
      const current = this.getOrInitGatewayPacketCapture(gatewayId);
      const stoppedState: Json = { ...current, active: false };
      this.gatewayPacketCaptureState.set(gatewayId, stoppedState);
      return { body: stoppedState };
    }
    return undefined;
  }

  private gatewayConfigShadow(
    method: string,
    path: string,
    body: Json | null,
    csrfToken: string | undefined,
    now: string,
  ): { status?: number; body: unknown } | undefined {
    const match = path.match(/^\/api\/v1\/gateways\/([^/]+)\/config-shadow$/);
    if (!match) return undefined;
    const gatewayId = decodeURIComponent(match[1]!);
    const refuse = (status: number, code: string, detail: string) => ({
      status,
      body: { type: 'about:blank', title: detail, status, detail, instance: path, code, traceId: '0'.repeat(32), retryable: false },
    });

    const gatewayDevice = (this.assetModel.devices as Json[]).find((d) => d.id === gatewayId && d.deviceType === 'GATEWAY');
    if (!gatewayDevice) return refuse(404, 'GATEWAY_NOT_FOUND', 'Gateway not found');

    const activePrincipal = this.principalOverride ?? principal;
    const caps = new Set<string>(activePrincipal.authorization?.capabilities ?? []);
    if (method === 'GET') {
      if (!caps.has('device.read')) return refuse(403, 'CREDENTIAL_FORBIDDEN', 'device.read required');
      return { body: this.getOrInitConfigShadow(gatewayId) };
    }
    if (method === 'PUT') {
      if (!caps.has('device.write')) return refuse(403, 'CREDENTIAL_FORBIDDEN', 'device.write required');
      if (!csrfToken) return refuse(403, 'CSRF_INVALID', 'CSRF token required');
      const credState = this.gatewayCredentialsState.get(gatewayId);
      if (credState?.revoked) return refuse(409, 'GATEWAY_REVOKED', 'Gateway identity has been revoked.');

      const reason = String(body?.reason ?? '').trim();
      if (!reason) return refuse(400, 'ENROLLMENT_REJECTED', 'reason is required');

      const shadow = this.getOrInitConfigShadow(gatewayId);
      const currentRev = Number(shadow.desired?.desiredRevision ?? 0);
      if (body?.expectedDesiredRevision !== undefined && Number(body.expectedDesiredRevision) !== currentRev) {
        return refuse(409, 'CONFIG_SHADOW_REVISION_CONFLICT', 'Config shadow desiredRevision conflict.');
      }

      const hasDriverConfigs = Boolean(body && Object.prototype.hasOwnProperty.call(body, 'driverConfigs') && body.driverConfigs !== undefined);
      if (hasDriverConfigs) {
        const err = this.validateShadowDriverConfigs(body?.driverConfigs);
        if (err) return refuse(422, 'CONFIG_SHADOW_INVALID', err);
      }

      const hasAutonomyPolicy = Boolean(body && Object.prototype.hasOwnProperty.call(body, 'autonomyPolicy') && body.autonomyPolicy !== undefined);
      if (hasAutonomyPolicy && body?.autonomyPolicy !== null) {
        const err = this.validateShadowAutonomyPolicy(body?.autonomyPolicy);
        if (err) return refuse(422, 'CONFIG_SHADOW_INVALID', err);
      }

      const hasEdgeRuleBundle = Boolean(body && Object.prototype.hasOwnProperty.call(body, 'edgeRuleBundle') && body.edgeRuleBundle !== undefined);
      if (hasEdgeRuleBundle && body?.edgeRuleBundle !== null) {
        const bundleObj = body?.edgeRuleBundle;
        if (
          !bundleObj
          || typeof bundleObj !== 'object'
          || !Number.isInteger(bundleObj.schemaVersion)
          || bundleObj.schemaVersion < 1
          || !Number.isInteger(bundleObj.bundleRevision)
          || bundleObj.bundleRevision < 0
          || typeof bundleObj.siteId !== 'string'
          || bundleObj.siteId.toLowerCase() !== SITE_ID
          || !Array.isArray(bundleObj.rules)
          || bundleObj.rules.length > 128
          || typeof bundleObj.edgeBundleDigest !== 'string'
          || !/^[a-f0-9]{64}$/.test(bundleObj.edgeBundleDigest)
        ) {
          return refuse(422, 'CONFIG_SHADOW_INVALID', 'edgeRuleBundle invalid');
        }
      }

      const nextRev = currentRev + 1;
      const nextDriverConfigs = hasDriverConfigs
        ? body!.driverConfigs
        : shadow.desired?.driverConfigs;
      const nextAutonomyPolicy = hasAutonomyPolicy
        ? body!.autonomyPolicy
        : shadow.desired && Object.prototype.hasOwnProperty.call(shadow.desired, 'autonomyPolicy')
          ? shadow.desired.autonomyPolicy
          : undefined;
      const nextEdgeRuleBundle = hasEdgeRuleBundle
        ? body!.edgeRuleBundle
        : shadow.desired && Object.prototype.hasOwnProperty.call(shadow.desired, 'edgeRuleBundle')
          ? shadow.desired.edgeRuleBundle
          : undefined;

      const desired: Json = {
        desiredRevision: nextRev,
        pointMappings: body?.pointMappings ?? shadow.desired?.pointMappings ?? [],
        samplingPolicies: body?.samplingPolicies ?? shadow.desired?.samplingPolicies ?? [],
        concentratorConfigs: body?.concentratorConfigs ?? shadow.desired?.concentratorConfigs ?? {},
        ...(nextDriverConfigs !== undefined ? { driverConfigs: nextDriverConfigs } : {}),
        ...(nextAutonomyPolicy !== undefined ? { autonomyPolicy: nextAutonomyPolicy } : {}),
        ...(nextEdgeRuleBundle !== undefined ? { edgeRuleBundle: nextEdgeRuleBundle } : {}),
        updatedBy: activePrincipal.principalId,
        reason,
        createdAt: shadow.desired?.createdAt ?? now,
        updatedAt: now,
      };
      const updatedShadow: Json = {
        ...shadow,
        desired,
        syncStatus: 'PENDING_SYNC',
        drift: [],
      };
      this.configShadows.set(gatewayId, updatedShadow);
      return { body: updatedShadow };
    }
    return undefined;
  }

  private validateShadowDriverConfigs(raw: unknown): string | null {
    if (!Array.isArray(raw)) return 'driverConfigs must be an array';
    const pointPattern = /^[a-z][a-z0-9_]{0,127}$/;
    const uint16KeyPattern = /^(?:0|[1-9]\d{0,4})$/;
    const rawTypes = new Set(['UINT16', 'INT16', 'UINT32', 'INT32', 'FLOAT32', 'BIT_BOOL', 'ENUM16']);
    const endians = new Set(['BIG_ENDIAN', 'LITTLE_ENDIAN']);
    const priorities = new Set(['VERY_HIGH', 'HIGH', 'MEDIUM', 'LOW']);
    const dataTypes = new Set(['DOUBLE', 'BOOLEAN', 'STRING', 'INTEGER']);
    const boundaries = new Set(['SOFT_REALTIME', 'HARD_REALTIME_SAFETY']);
    const bacnetTypes = new Set([
      'ANALOG_INPUT', 'ANALOG_OUTPUT', 'ANALOG_VALUE',
      'BINARY_INPUT', 'BINARY_OUTPUT', 'BINARY_VALUE',
      'DEVICE',
      'MULTI_STATE_INPUT', 'MULTI_STATE_OUTPUT', 'MULTI_STATE_VALUE',
    ]);
    const bacnetInputOnly = new Set([
      'ANALOG_INPUT', 'BINARY_INPUT', 'MULTI_STATE_INPUT', 'DEVICE',
    ]);
    const capabilityProfiles = new Set([
      'VARIABLE_SPEED_PUMP',
      'CHILLER',
      'COOLING_TOWER',
      'ELECTRICITY_METER',
      'THERMAL_ENERGY_METER',
      'WEATHER_STATION',
      'ZONE_TEMPERATURE_SENSOR',
    ]);
    const seenDevices = new Set<string>();
    for (let i = 0; i < raw.length; i += 1) {
      const drv = raw[i] as Json | null;
      if (!drv || typeof drv !== 'object') return `driverConfigs[${i}] must be an object`;
      const deviceKey = typeof drv.deviceKey === 'string' ? drv.deviceKey.trim() : '';
      if (!deviceKey || deviceKey.length > 128 || deviceKey.includes('/')) {
        return `driverConfigs[${i}].deviceKey invalid`;
      }
      if (seenDevices.has(deviceKey)) {
        return `driverConfigs[${i}].deviceKey duplicate`;
      }
      seenDevices.add(deviceKey);
      if (
        drv.driverType !== 'MODBUS_TCP' &&
        drv.driverType !== 'MODBUS_RTU' &&
        drv.driverType !== 'BACNET_IP' &&
        drv.driverType !== 'OPC_UA'
      ) {
        return `driverConfigs[${i}].driverType invalid`;
      }
      const endpoint = typeof drv.endpoint === 'string' ? drv.endpoint.trim() : '';
      if (!endpoint || endpoint.length > 256) {
        return `driverConfigs[${i}].endpoint invalid`;
      }
      if (drv.capabilityProfile !== undefined) {
        if (typeof drv.capabilityProfile !== 'string' || !capabilityProfiles.has(drv.capabilityProfile.trim())) {
          return `driverConfigs[${i}].capabilityProfile invalid`;
        }
      }
      if (!Number.isInteger(drv.timeoutMs) || drv.timeoutMs < 100 || drv.timeoutMs > 30000) {
        return `driverConfigs[${i}].timeoutMs out of range`;
      }
      if (!Number.isInteger(drv.retries) || drv.retries < 0 || drv.retries > 10) {
        return `driverConfigs[${i}].retries out of range`;
      }

      if (drv.driverType === 'BACNET_IP') {
        if (drv.unitId !== undefined || drv.registers !== undefined || drv.opcua !== undefined) {
          return `driverConfigs[${i}] BACNET_IP cannot specify unitId, registers, or opcua`;
        }
        if (!isValidModbusTcpEndpoint(endpoint)) {
          return `driverConfigs[${i}].endpoint must be host:port`;
        }
        const bac = drv.bacnet as Json | null;
        if (!bac || typeof bac !== 'object') return `driverConfigs[${i}].bacnet required`;
        if (!Number.isInteger(bac.deviceInstance) || bac.deviceInstance < 0 || bac.deviceInstance > 4194302) {
          return `driverConfigs[${i}].bacnet.deviceInstance out of range`;
        }
        if (bac.networkNumber !== undefined && (!Number.isInteger(bac.networkNumber) || bac.networkNumber < 0 || bac.networkNumber > 65534)) {
          return `driverConfigs[${i}].bacnet.networkNumber out of range`;
        }
        if (bac.covLifetimeSeconds !== undefined && (!Number.isInteger(bac.covLifetimeSeconds) || bac.covLifetimeSeconds < 0 || bac.covLifetimeSeconds > 86400)) {
          return `driverConfigs[${i}].bacnet.covLifetimeSeconds out of range`;
        }
        if (bac.writePriority !== undefined && (!Number.isInteger(bac.writePriority) || bac.writePriority < 1 || bac.writePriority > 16)) {
          return `driverConfigs[${i}].bacnet.writePriority out of range`;
        }
        if (!Array.isArray(bac.objects) || bac.objects.length < 1 || bac.objects.length > 256) {
          return `driverConfigs[${i}].bacnet.objects must have 1..256 entries`;
        }
        const seenPoints = new Set<string>();
        const seenObjs = new Set<string>();
        for (let j = 0; j < bac.objects.length; j += 1) {
          const obj = bac.objects[j] as Json | null;
          if (!obj || typeof obj !== 'object') return `driverConfigs[${i}].bacnet.objects[${j}] must be an object`;
          const pointCode = typeof obj.pointCode === 'string' ? obj.pointCode.trim() : '';
          if (!pointPattern.test(pointCode) || seenPoints.has(pointCode)) {
            return `driverConfigs[${i}].bacnet.objects[${j}].pointCode invalid`;
          }
          seenPoints.add(pointCode);
          if (obj.safetyBoundary !== undefined && !boundaries.has(obj.safetyBoundary)) {
            return `driverConfigs[${i}].bacnet.objects[${j}].safetyBoundary invalid`;
          }
          if (!bacnetTypes.has(obj.objectType)) {
            return `driverConfigs[${i}].bacnet.objects[${j}].objectType invalid`;
          }
          if (!Number.isInteger(obj.objectInstance) || obj.objectInstance < 0 || obj.objectInstance > 4194302) {
            return `driverConfigs[${i}].bacnet.objects[${j}].objectInstance out of range`;
          }
          const propId = obj.propertyId !== undefined ? obj.propertyId : 85;
          if (!Number.isInteger(propId) || propId < 0 || propId > 4194303) {
            return `driverConfigs[${i}].bacnet.objects[${j}].propertyId out of range`;
          }
          if (obj.writable) {
            if (bacnetInputOnly.has(obj.objectType) || propId !== 85 || isShadowHardRealtimePoint(pointCode, obj.semanticChannel, obj.safetyBoundary)) {
              return `driverConfigs[${i}].bacnet.objects[${j}].writable forbidden`;
            }
          }
          const objKey = `${obj.objectType}:${obj.objectInstance}:${propId}`;
          if (seenObjs.has(objKey)) {
            return `driverConfigs[${i}].bacnet.objects[${j}] duplicate object mapping`;
          }
          seenObjs.add(objKey);
          if (obj.dataType !== undefined && !dataTypes.has(obj.dataType)) {
            return `driverConfigs[${i}].bacnet.objects[${j}].dataType invalid`;
          }
          if (!priorities.has(obj.pollPriority)) {
            return `driverConfigs[${i}].bacnet.objects[${j}].pollPriority invalid`;
          }
        }
        continue;
      }

      if (drv.driverType === 'OPC_UA') {
        if (drv.unitId !== undefined || drv.registers !== undefined || drv.bacnet !== undefined) {
          return `driverConfigs[${i}] OPC_UA cannot specify unitId, registers, or bacnet`;
        }
        if (!isValidOpcuaShadowEndpoint(endpoint)) {
          return `driverConfigs[${i}].endpoint must use opc.tcp://host:port`;
        }
        const ua = drv.opcua as Json | null;
        if (!ua || typeof ua !== 'object') return `driverConfigs[${i}].opcua required`;
        if (ua.securityPolicy === 'None' && ua.securityMode !== 'None') {
          return `driverConfigs[${i}].opcua securityMode must match None`;
        }
        if (ua.securityPolicy === 'Basic256Sha256') {
          if (ua.securityMode !== 'Sign' && ua.securityMode !== 'SignAndEncrypt') {
            return `driverConfigs[${i}].opcua securityMode invalid`;
          }
        } else if (ua.securityPolicy !== 'None') {
          return `driverConfigs[${i}].opcua.securityPolicy invalid`;
        }
        const authMode = ua.authMode ?? 'ANONYMOUS';
        if (authMode === 'ANONYMOUS' && ua.username) {
          return `driverConfigs[${i}].opcua.username forbidden for ANONYMOUS`;
        }
        if (authMode === 'USERNAME' && (!ua.username || !ua.credentialRef)) {
          return `driverConfigs[${i}].opcua USERNAME requires username and credentialRef`;
        }
        if (authMode !== 'ANONYMOUS' && authMode !== 'CERTIFICATE' && authMode !== 'USERNAME') {
          return `driverConfigs[${i}].opcua.authMode invalid`;
        }
        if (ua.subscriptionIntervalMs !== undefined && (!Number.isInteger(ua.subscriptionIntervalMs) || ua.subscriptionIntervalMs < 50 || ua.subscriptionIntervalMs > 60000)) {
          return `driverConfigs[${i}].opcua.subscriptionIntervalMs out of range`;
        }
        if (!Array.isArray(ua.nodes) || ua.nodes.length < 1 || ua.nodes.length > 256) {
          return `driverConfigs[${i}].opcua.nodes must have 1..256 entries`;
        }
        const seenPoints = new Set<string>();
        const seenNodeIds = new Set<string>();
        for (let j = 0; j < ua.nodes.length; j += 1) {
          const node = ua.nodes[j] as Json | null;
          if (!node || typeof node !== 'object') return `driverConfigs[${i}].opcua.nodes[${j}] must be an object`;
          const pointCode = typeof node.pointCode === 'string' ? node.pointCode.trim() : '';
          if (!pointPattern.test(pointCode) || seenPoints.has(pointCode)) {
            return `driverConfigs[${i}].opcua.nodes[${j}].pointCode invalid`;
          }
          seenPoints.add(pointCode);
          if (node.safetyBoundary !== undefined && !boundaries.has(node.safetyBoundary)) {
            return `driverConfigs[${i}].opcua.nodes[${j}].safetyBoundary invalid`;
          }
          if (node.writable && isShadowHardRealtimePoint(pointCode, node.semanticChannel, node.safetyBoundary)) {
            return `driverConfigs[${i}].opcua.nodes[${j}].writable forbidden by EDGE-003`;
          }
          const canonNodeId = canonicalShadowOpcuaNodeId(typeof node.nodeId === 'string' ? node.nodeId : '');
          if (!canonNodeId || seenNodeIds.has(canonNodeId)) {
            return `driverConfigs[${i}].opcua.nodes[${j}].nodeId invalid or duplicate`;
          }
          seenNodeIds.add(canonNodeId);
          if (node.dataType !== undefined && !dataTypes.has(node.dataType)) {
            return `driverConfigs[${i}].opcua.nodes[${j}].dataType invalid`;
          }
          if (!priorities.has(node.pollPriority)) {
            return `driverConfigs[${i}].opcua.nodes[${j}].pollPriority invalid`;
          }
        }
        continue;
      }

      if (drv.bacnet !== undefined || drv.opcua !== undefined) {
        return `driverConfigs[${i}] Modbus cannot specify bacnet or opcua`;
      }
      if (drv.driverType === 'MODBUS_TCP' && !isValidModbusTcpEndpoint(endpoint)) {
        return `driverConfigs[${i}].endpoint must be host:port`;
      }
      if (!Number.isInteger(drv.unitId) || drv.unitId < 1 || drv.unitId > 247) {
        return `driverConfigs[${i}].unitId out of range`;
      }
      if (!Array.isArray(drv.registers) || drv.registers.length < 1 || drv.registers.length > 256) {
        return `driverConfigs[${i}].registers must have 1..256 entries`;
      }
      const seenPoints = new Set<string>();
      const seenBits = new Set<string>();
      for (let j = 0; j < drv.registers.length; j += 1) {
        const reg = drv.registers[j] as Json | null;
        if (!reg || typeof reg !== 'object') return `driverConfigs[${i}].registers[${j}] must be an object`;
        const pointCode = typeof reg.pointCode === 'string' ? reg.pointCode.trim() : '';
        if (!pointPattern.test(pointCode)) {
          return `driverConfigs[${i}].registers[${j}].pointCode invalid`;
        }
        if (seenPoints.has(pointCode)) {
          return `driverConfigs[${i}].registers[${j}].pointCode duplicate`;
        }
        seenPoints.add(pointCode);
        if (reg.semanticChannel !== undefined) {
          const sem = typeof reg.semanticChannel === 'string' ? reg.semanticChannel.trim() : '';
          if (!sem || sem.length > 64) {
            return `driverConfigs[${i}].registers[${j}].semanticChannel invalid`;
          }
        }
        if (reg.functionCode !== 3 && reg.functionCode !== 4) {
          return `driverConfigs[${i}].registers[${j}].functionCode invalid`;
        }
        if (reg.writeFunctionCode !== undefined) {
          if (reg.writeFunctionCode !== 6 && reg.writeFunctionCode !== 16) {
            return `driverConfigs[${i}].registers[${j}].writeFunctionCode invalid`;
          }
          if (reg.functionCode === 4) {
            return `driverConfigs[${i}].registers[${j}].writeFunctionCode forbidden for FC4`;
          }
        }
        if (!rawTypes.has(reg.rawType) || !endians.has(reg.byteOrder) || !endians.has(reg.wordOrder) || !priorities.has(reg.pollPriority)) {
          return `driverConfigs[${i}].registers[${j}] enum invalid`;
        }
        if (!Number.isInteger(reg.address) || reg.address < 0 || reg.address > 65535) {
          return `driverConfigs[${i}].registers[${j}].address out of range`;
        }
        const expectedCount = reg.rawType === 'UINT32' || reg.rawType === 'INT32' || reg.rawType === 'FLOAT32' ? 2 : 1;
        if (!Number.isInteger(reg.registerCount) || reg.registerCount !== expectedCount) {
          return `driverConfigs[${i}].registers[${j}].registerCount invalid`;
        }
        if (reg.address + reg.registerCount > 65536) {
          return `driverConfigs[${i}].registers[${j}] address+registerCount exceeds 65536`;
        }
        if (reg.writeFunctionCode === 6 && reg.registerCount !== 1) {
          return `driverConfigs[${i}].registers[${j}].writeFunctionCode 6 requires registerCount 1`;
        }
        if (reg.rawType === 'BIT_BOOL') {
          if (!Number.isInteger(reg.bitIndex) || reg.bitIndex < 0 || reg.bitIndex > 15) {
            return `driverConfigs[${i}].registers[${j}].bitIndex out of range`;
          }
          const bitKey = `${reg.functionCode}:${reg.address}:${reg.bitIndex}`;
          if (seenBits.has(bitKey)) {
            return `driverConfigs[${i}].registers[${j}] duplicate BIT_BOOL mapping`;
          }
          seenBits.add(bitKey);
        } else if (reg.bitIndex !== undefined) {
          return `driverConfigs[${i}].registers[${j}].bitIndex only valid for BIT_BOOL`;
        }
        if (typeof reg.scale !== 'number' || !Number.isFinite(reg.scale) || reg.scale === 0 || typeof reg.offset !== 'number' || !Number.isFinite(reg.offset)) {
          return `driverConfigs[${i}].registers[${j}] scale/offset invalid`;
        }
        if (reg.rawType === 'ENUM16') {
          if (!reg.enumMap || typeof reg.enumMap !== 'object' || Array.isArray(reg.enumMap)) {
            return `driverConfigs[${i}].registers[${j}].enumMap required`;
          }
          const entries = Object.entries(reg.enumMap as Record<string, unknown>);
          if (entries.length === 0) {
            return `driverConfigs[${i}].registers[${j}].enumMap must be non-empty`;
          }
          const seenEnumKeys = new Set<string>();
          for (const [rawKey, rawVal] of entries) {
            const key = rawKey.trim();
            if (!uint16KeyPattern.test(key) || Number(key) > 65535 || seenEnumKeys.has(key)) {
              return `driverConfigs[${i}].registers[${j}].enumMap key invalid`;
            }
            seenEnumKeys.add(key);
            if (typeof rawVal !== 'string' || rawVal.trim().length < 1 || rawVal.trim().length > 64) {
              return `driverConfigs[${i}].registers[${j}].enumMap value invalid`;
            }
          }
        } else if (reg.enumMap !== undefined && (typeof reg.enumMap !== 'object' || reg.enumMap === null || Array.isArray(reg.enumMap) || Object.keys(reg.enumMap).length > 0)) {
          return `driverConfigs[${i}].registers[${j}].enumMap only valid for ENUM16`;
        }
      }
    }
    return null;
  }

  private validateShadowAutonomyPolicy(raw: unknown): string | null {
    if (!raw || typeof raw !== 'object') return 'autonomyPolicy must be an object or null';
    const policy = raw as Json;
    if (typeof policy.enabled !== 'boolean') return 'autonomyPolicy.enabled must be boolean';
    if (!Number.isInteger(policy.offlineGraceSeconds) || policy.offlineGraceSeconds < 10 || policy.offlineGraceSeconds > 3600) {
      return 'autonomyPolicy.offlineGraceSeconds out of range';
    }
    if (typeof policy.defaultChilledWaterSupplySetpointC !== 'number' || policy.defaultChilledWaterSupplySetpointC < 4 || policy.defaultChilledWaterSupplySetpointC > 18) {
      return 'autonomyPolicy.defaultChilledWaterSupplySetpointC out of range';
    }
    for (const key of ['minPumpFrequencyHz', 'defaultPumpFrequencyHz', 'maxPumpFrequencyHz'] as const) {
      if (typeof policy[key] !== 'number' || policy[key] < 15 || policy[key] > 50) {
        return `autonomyPolicy.${key} out of range`;
      }
    }
    if (policy.minPumpFrequencyHz > policy.defaultPumpFrequencyHz || policy.defaultPumpFrequencyHz > policy.maxPumpFrequencyHz) {
      return 'autonomyPolicy pump frequency bounds invalid';
    }
    if (!Number.isInteger(policy.minRunSeconds) || policy.minRunSeconds < 0 || policy.minRunSeconds > 3600) {
      return 'autonomyPolicy.minRunSeconds out of range';
    }
    if (!Number.isInteger(policy.minStopSeconds) || policy.minStopSeconds < 0 || policy.minStopSeconds > 3600) {
      return 'autonomyPolicy.minStopSeconds out of range';
    }
    if (!Number.isInteger(policy.snapshotIntervalSeconds) || policy.snapshotIntervalSeconds < 30 || policy.snapshotIntervalSeconds > 3600) {
      return 'autonomyPolicy.snapshotIntervalSeconds out of range';
    }
    return null;
  }

  private filterRegistryItems(
    items: Json[],
    query: URLSearchParams,
    kind: 'ASSET' | 'DEVICE',
  ): Json[] {
    const status = query.get('status');
    const assetType = query.get('assetType');
    const deviceType = query.get('deviceType');
    const spaceId = query.get('spaceId');
    const templateKey = query.get('templateKey');
    const templateRevisionId = query.get('templateRevisionId');
    const rawTags = query.getAll('tag');

    let spaceScope: Set<string> | null = null;
    if (spaceId) {
      spaceScope = new Set<string>([spaceId]);
      let expanded = true;
      while (expanded) {
        expanded = false;
        for (const sp of this.assetModel.spaces as Json[]) {
          if (sp.parentSpaceId && spaceScope.has(sp.parentSpaceId) && !spaceScope.has(sp.id)) {
            spaceScope.add(sp.id);
            expanded = true;
          }
        }
      }
    }

    return items.filter((item) => {
      if (status && item.status !== status) return false;
      if (kind === 'ASSET' && assetType && item.assetType !== assetType) return false;
      if (kind === 'DEVICE' && deviceType && item.deviceType !== deviceType) return false;
      if (spaceScope) {
        const rels = this.assetModel.relationships as Json[];
        const directSpace = rels.some(
          (r) => !r.validTo && r.fromId === item.id && (r.role === 'INSTALLED_IN' || r.role === 'SERVES') && spaceScope!.has(r.toId),
        );
        const viaAsset = kind === 'DEVICE' && rels.some(
          (devAsset) =>
            !devAsset.validTo &&
            devAsset.fromId === item.id &&
            devAsset.toType === 'ASSET' &&
            rels.some(
              (assetSpace) =>
                !assetSpace.validTo &&
                assetSpace.fromId === devAsset.toId &&
                (assetSpace.role === 'INSTALLED_IN' || assetSpace.role === 'SERVES') &&
                spaceScope!.has(assetSpace.toId),
            ),
        );
        if (!directSpace && !viaAsset) return false;
      }
      if (templateKey) {
        const assigned = this.assignedTemplateKeyByTargetId.get(item.id);
        if (!assigned || assigned.templateKey !== templateKey) return false;
      }
      if (templateRevisionId) {
        const assigned = this.assignedTemplateKeyByTargetId.get(item.id);
        if (!assigned || assigned.templateRevisionId !== templateRevisionId) return false;
      }
      for (const rawTag of rawTags) {
        const itemTags: Record<string, string> = item.tags ?? {};
        const sepIdx = rawTag.indexOf(':');
        if (sepIdx >= 0) {
          const key = rawTag.slice(0, sepIdx);
          const val = rawTag.slice(sepIdx + 1);
          if (itemTags[key] !== val) return false;
        } else if (!Object.prototype.hasOwnProperty.call(itemTags, rawTag)) {
          return false;
        }
      }
      return true;
    });
  }

  private registryP1(
    method: string,
    path: string,
    query: URLSearchParams,
    body: Json | null,
    csrfToken: string | undefined,
    now: string,
  ): { status?: number; body: unknown } | undefined {
    const refuse = (status: number, code: string, detail: string) => ({
      status,
      body: { type: 'about:blank', title: detail, status, detail, instance: path, code, traceId: '0'.repeat(32), retryable: false },
    });
    const expectedCsrfToken = this.principalOverride?.session?.csrfToken ?? principal.session.csrfToken;
    const requireCsrf = () => (csrfToken && csrfToken === expectedCsrfToken
      ? undefined
      : refuse(403, 'CSRF_TOKEN_INVALID', 'CSRF token required.'));

    if (method === 'GET' && path === '/api/v1/templates') {
      const kind = query.get('templateKind');
      const byTemplateId = new Map<string, Json>();
      for (const rev of this.templateRevisions) {
        if (kind && rev.templateKind !== kind) continue;
        const prev = byTemplateId.get(rev.templateId);
        if (!prev || rev.revisionNumber > prev.revisionNumber) {
          byTemplateId.set(rev.templateId, rev);
        }
      }
      const items = Array.from(byTemplateId.values()).map((rev) => ({
        id: rev.templateId,
        tenantId: rev.tenantId,
        templateKey: rev.templateKey,
        templateKind: rev.templateKind,
        latestRevisionId: rev.id,
        latestRevisionNumber: rev.revisionNumber,
        releasedAt: rev.releasedAt,
        createdAt: rev.releasedAt,
      }));
      return { body: { items, hasMore: false, nextCursor: null } };
    }

    const revMatch = path.match(/^\/api\/v1\/templates\/revisions\/([^/]+)$/);
    if (method === 'GET' && revMatch) {
      const rev = this.templateRevisions.find((item) => item.id === decodeURIComponent(revMatch[1]!));
      return rev ? { body: rev } : refuse(404, 'RESOURCE_NOT_FOUND', 'Template revision not found');
    }

    if (method === 'POST' && path === '/api/v1/templates/revisions') {
      const denied = requireCsrf();
      if (denied) return denied;
      const existing = this.templateRevisions.filter((item) => item.templateKey === body?.templateKey);
      const templateId = existing[0]?.templateId ?? this.nextUuidV7('7000');
      const revisionNumber = existing.reduce((max, item) => Math.max(max, item.revisionNumber), 0) + 1;
      const rev: Json = {
        id: this.nextUuidV7('7100'),
        tenantId: this.assetModel.tenantId,
        templateId,
        templateKey: body!.templateKey,
        templateKind: body!.templateKind,
        revisionNumber,
        status: 'RELEASED',
        payload: body!.payload ?? {},
        releaseReferences: body!.releaseReferences ?? {},
        releasedAt: now,
      };
      this.templateRevisions.unshift(rev);
      return { status: 201, body: rev };
    }

    const assignMatch = path.match(/^\/api\/v1\/sites\/([^/]+)\/template-assignments$/);
    if (method === 'GET' && assignMatch) {
      const targetSiteId = decodeURIComponent(assignMatch[1]!);
      const targetType = query.get('targetType');
      const targetId = query.get('targetId');
      const items = this.templateAssignments.filter(
        (item) =>
          item.siteId === targetSiteId &&
          (!targetType || item.targetType === targetType) &&
          (!targetId || item.targetId === targetId),
      );
      return { body: { items, hasMore: false, nextCursor: null } };
    }

    if (method === 'POST' && path === '/api/v1/templates/assignments') {
      const denied = requireCsrf();
      if (denied) return denied;
      const rev = this.templateRevisions.find((item) => item.id === body?.templateRevisionId);
      if (!rev) return refuse(404, 'RESOURCE_NOT_FOUND', 'Template revision not found');
      for (const prev of this.templateAssignments) {
        if (!prev.validTo && prev.targetType === body?.targetType && prev.targetId === body?.targetId) {
          prev.validTo = now;
        }
      }
      const created: Json = {
        id: this.nextUuidV7('7200'),
        tenantId: this.assetModel.tenantId,
        siteId: body!.siteId,
        targetType: body!.targetType,
        targetId: body!.targetId,
        templateRevisionId: body!.templateRevisionId,
        validFrom: body!.effectiveAt ?? now,
        revision: 1,
      };
      this.templateAssignments.unshift(created);
      this.assignedTemplateKeyByTargetId.set(body!.targetId, {
        templateKey: rev.templateKey,
        templateRevisionId: rev.id,
      });
      if (body!.targetType === 'DEVICE' && Array.isArray(rev.payload?.standardPoints)) {
        for (const pt of rev.payload.standardPoints as Json[]) {
          const exists = (this.assetModel.telemetryPoints as Json[]).some(
            (existing) => existing.reportingDeviceId === body!.targetId && existing.pointCode === pt.pointCode,
          );
          if (!exists) {
            (this.assetModel.telemetryPoints as Json[]).push({
              id: this.nextUuidV7('7300'),
              tenantId: this.assetModel.tenantId,
              siteId: body!.siteId,
              reportingDeviceId: body!.targetId,
              sensorId: null,
              pointCode: pt.pointCode,
              sourceKey: pt.sourceKey || pt.pointCode,
              displayName: pt.displayName,
              pointType: pt.pointType,
              valueType: pt.valueType,
              unit: pt.unit ?? null,
              writable: Boolean(pt.writable),
              sampleIntervalMs: pt.sampleIntervalMs ?? 5000,
              publishIntervalMs: pt.publishIntervalMs ?? 5000,
              staleAfterMs: pt.staleAfterMs ?? 15000,
              counterDecreaseMode: pt.counterDecreaseMode ?? null,
              counterRolloverModulus: pt.counterRolloverModulus ?? null,
              sourceMetadata: { materializedByTemplateKey: rev.templateKey },
              status: 'ACTIVE',
              revision: 1,
              createdAt: now,
              updatedAt: now,
            });
          }
        }
        this.assetModel.counts = {
          ...this.assetModel.counts,
          points: (this.assetModel.telemetryPoints as Json[]).length,
        };
      }
      return { status: 201, body: created };
    }

    if (method === 'GET' && path === '/api/v1/assets') {
      const combined = [...(this.assetModel.assets as Json[]), ...this.extraCrossSiteAssets];
      return { body: { items: this.filterRegistryItems(combined, query, 'ASSET'), hasMore: false, nextCursor: null } };
    }
    if (method === 'GET' && path === '/api/v1/devices') {
      const combined = [...(this.assetModel.devices as Json[]), ...this.extraCrossSiteDevices];
      return { body: { items: this.filterRegistryItems(combined, query, 'DEVICE'), hasMore: false, nextCursor: null } };
    }

    const siteAssetsMatch = path.match(/^\/api\/v1\/sites\/([^/]+)\/assets(?:\/([^/]+))?$/);
    if (siteAssetsMatch) {
      const siteId = decodeURIComponent(siteAssetsMatch[1]!);
      const assetId = siteAssetsMatch[2] ? decodeURIComponent(siteAssetsMatch[2]) : null;
      if (method === 'GET' && !assetId) {
        const list = siteId === SITE_ID
          ? (this.assetModel.assets as Json[])
          : this.extraCrossSiteAssets.filter((item) => item.siteId === siteId);
        return { body: { items: this.filterRegistryItems(list, query, 'ASSET'), hasMore: false, nextCursor: null } };
      }
      if (method === 'POST' && !assetId) {
        const denied = requireCsrf();
        if (denied) return denied;
        const created: Json = {
          id: this.nextUuidV7('7400'),
          tenantId: this.assetModel.tenantId,
          siteId,
          code: body!.code,
          displayName: body!.displayName,
          assetType: body!.assetType,
          status: body!.status ?? 'ACTIVE',
          revision: 1,
          createdAt: now,
          updatedAt: now,
          ...(body!.tags ? { tags: body!.tags } : {}),
        };
        if (siteId === SITE_ID) {
          this.assetModel.assets = [...(this.assetModel.assets as Json[]), created];
          this.assetModel.counts = { ...this.assetModel.counts, assets: this.assetModel.assets.length };
        } else {
          this.extraCrossSiteAssets.push(created);
        }
        return { status: 201, body: created };
      }
      if (method === 'PATCH' && assetId) {
        const denied = requireCsrf();
        if (denied) return denied;
        const updateTarget = (list: Json[]) => {
          const idx = list.findIndex((item) => item.id === assetId);
          if (idx < 0) return null;
          const prev = list[idx]!;
          if (body?.meta?.expectedRevision !== undefined && body.meta.expectedRevision !== prev.revision) {
            return 'CONFLICT' as const;
          }
          const next = {
            ...prev,
            code: body!.code ?? prev.code,
            displayName: body!.displayName ?? prev.displayName,
            assetType: body!.assetType ?? prev.assetType,
            status: body!.status ?? prev.status,
            tags: body!.tags ?? prev.tags ?? {},
            revision: prev.revision + 1,
            updatedAt: now,
          };
          list[idx] = next;
          return next;
        };
        const updated =
          updateTarget(this.assetModel.assets as Json[]) ??
          updateTarget(this.extraCrossSiteAssets);
        if (updated === 'CONFLICT') return refuse(409, 'REGISTRY_REVISION_CONFLICT', 'Asset revision conflict');
        if (!updated) return refuse(404, 'RESOURCE_NOT_FOUND', 'Asset not found');
        return { body: updated };
      }
    }

    const replaceHardwareMatch = path.match(/^\/api\/v1\/sites\/([^/]+)\/devices\/([^/]+)\/replace-hardware$/);
    if (method === 'POST' && replaceHardwareMatch) {
      const denied = requireCsrf();
      if (denied) return denied;
      const siteId = decodeURIComponent(replaceHardwareMatch[1]!);
      const deviceId = decodeURIComponent(replaceHardwareMatch[2]!);
      const list = siteId === SITE_ID
        ? (this.assetModel.devices as Json[])
        : this.extraCrossSiteDevices;
      const idx = list.findIndex((item) => item.id === deviceId && item.siteId === siteId);
      if (idx < 0) return refuse(404, 'RESOURCE_NOT_FOUND', 'Device not found');
      const prev = list[idx]!;
      if (prev.status !== 'ACTIVE') {
        return refuse(400, 'REGISTRY_MUTATION_INVALID', 'Inactive device cannot replace hardware');
      }
      const newExternalId = typeof body?.newExternalId === 'string' ? body.newExternalId.trim() : '';
      const reason = typeof body?.meta?.reason === 'string' ? body.meta.reason.trim() : '';
      if (!newExternalId || !reason) {
        return refuse(400, 'REGISTRY_MUTATION_INVALID', 'newExternalId and reason are required');
      }
      if (body?.meta?.expectedRevision !== prev.revision) {
        return refuse(409, 'REGISTRY_REVISION_CONFLICT', 'Device revision conflict');
      }
      const requestedGatewayId = typeof body?.newGatewayDeviceId === 'string' ? body.newGatewayDeviceId : null;
      if (requestedGatewayId) {
        if (prev.deviceType === 'GATEWAY') {
          return refuse(400, 'REGISTRY_MUTATION_INVALID', 'Gateway device cannot set parent gateway');
        }
        const gateway = list.find(
          (item) => item.id === requestedGatewayId && item.siteId === siteId && item.deviceType === 'GATEWAY' && item.status === 'ACTIVE',
        );
        if (!gateway) {
          return refuse(400, 'REGISTRY_MUTATION_INVALID', 'Target gateway device is invalid or inactive');
        }
      }
      const previousExternalId: string | null = typeof prev.externalId === 'string' ? prev.externalId : null;
      const previousGatewayDeviceId: string | null = this.deviceGatewayByDeviceId.get(deviceId) ?? null;
      const previousProtocolAddress: Json | null = prev.protocolAddress ?? null;
      const nextProtocolAddress: Json | null = body?.newProtocolAddress ?? previousProtocolAddress;
      const nextGatewayDeviceId: string | null = requestedGatewayId ?? previousGatewayDeviceId;
      if (nextGatewayDeviceId) {
        this.deviceGatewayByDeviceId.set(deviceId, nextGatewayDeviceId);
      }
      const nextDevice: Json = {
        ...prev,
        externalId: newExternalId,
        ...(nextProtocolAddress ? { protocolAddress: nextProtocolAddress } : {}),
        revision: prev.revision + 1,
        updatedAt: now,
      };
      list[idx] = nextDevice;
      return {
        status: 201,
        body: {
          replacementId: this.nextUuidV7('7600'),
          tenantId: this.assetModel.tenantId,
          siteId,
          deviceId: nextDevice.id,
          revision: nextDevice.revision,
          previousExternalId,
          newExternalId,
          previousGatewayDeviceId,
          newGatewayDeviceId: nextGatewayDeviceId,
          previousProtocolAddress,
          newProtocolAddress: nextProtocolAddress,
          reason,
          replacedBy: this.principalOverride?.principalId ?? MY_ID,
          replacedAt: now,
          device: nextDevice,
          replayed: false,
        },
      };
    }

    const siteDevicesMatch = path.match(/^\/api\/v1\/sites\/([^/]+)\/devices(?:\/([^/]+))?$/);
    if (siteDevicesMatch) {
      const siteId = decodeURIComponent(siteDevicesMatch[1]!);
      const deviceId = siteDevicesMatch[2] ? decodeURIComponent(siteDevicesMatch[2]) : null;
      if (method === 'GET' && !deviceId) {
        const list = siteId === SITE_ID
          ? (this.assetModel.devices as Json[])
          : this.extraCrossSiteDevices.filter((item) => item.siteId === siteId);
        return { body: { items: this.filterRegistryItems(list, query, 'DEVICE'), hasMore: false, nextCursor: null } };
      }
      if (method === 'POST' && !deviceId) {
        const denied = requireCsrf();
        if (denied) return denied;
        const created: Json = {
          id: this.nextUuidV7('7500'),
          tenantId: this.assetModel.tenantId,
          siteId,
          code: body!.code,
          displayName: body!.displayName,
          deviceType: body!.deviceType,
          status: body!.status ?? 'ACTIVE',
          revision: 1,
          createdAt: now,
          updatedAt: now,
          ...(body!.tags ? { tags: body!.tags } : {}),
        };
        if (siteId === SITE_ID) {
          this.assetModel.devices = [...(this.assetModel.devices as Json[]), created];
          this.assetModel.counts = { ...this.assetModel.counts, deviceEndpoints: this.assetModel.devices.length };
        } else {
          this.extraCrossSiteDevices.push(created);
        }
        return { status: 201, body: created };
      }
      if (method === 'PATCH' && deviceId) {
        const denied = requireCsrf();
        if (denied) return denied;
        const updateTarget = (list: Json[]) => {
          const idx = list.findIndex((item) => item.id === deviceId);
          if (idx < 0) return null;
          const prev = list[idx]!;
          if (body?.meta?.expectedRevision !== undefined && body.meta.expectedRevision !== prev.revision) {
            return 'CONFLICT' as const;
          }
          const next = {
            ...prev,
            code: body!.code ?? prev.code,
            displayName: body!.displayName ?? prev.displayName,
            deviceType: body!.deviceType ?? prev.deviceType,
            status: body!.status ?? prev.status,
            tags: body!.tags ?? prev.tags ?? {},
            revision: prev.revision + 1,
            updatedAt: now,
          };
          list[idx] = next;
          return next;
        };
        const updated =
          updateTarget(this.assetModel.devices as Json[]) ??
          updateTarget(this.extraCrossSiteDevices);
        if (updated === 'CONFLICT') return refuse(409, 'REGISTRY_REVISION_CONFLICT', 'Device revision conflict');
        if (!updated) return refuse(404, 'RESOURCE_NOT_FOUND', 'Device not found');
        return { body: updated };
      }
    }

    const devicePointsMatch = path.match(/^\/api\/v1\/devices\/([^/]+)\/points$/);
    if (method === 'GET' && devicePointsMatch) {
      const targetDeviceId = decodeURIComponent(devicePointsMatch[1]!);
      const items = (this.assetModel.telemetryPoints as Json[]).filter(
        (pt) => pt.reportingDeviceId === targetDeviceId,
      );
      return { body: { items, hasMore: false, nextCursor: null } };
    }

    return undefined;
  }

  private getOrInitConcentratorState(gatewayId: string, unitId: number, now: string): Json {
    const key = `${gatewayId}:${unitId}`;
    const existing = this.concentratorStates.get(key);
    if (existing) return existing;

    const slots: Json[] = Array.from({ length: 200 }, (_, index) => {
      const slot = index + 1;
      const presetEids = [50, 51, 55, 13, 14, 53, 54];
      const eid = slot <= presetEids.length ? presetEids[slot - 1]! : slot <= 23 ? 100 + slot : 0;
      return { slot, eid };
    });

    const channels: Json[] = Array.from({ length: 23 }, (_, index) => {
      const channel = index + 1;
      const eid = slots[index]!.eid;
      if (channel === 1) return { channel, eid, online: true, sensorType: 1, sensorModel: 'WHT20-N', temperatureC: 24.6, voltageMv: 2980, rssiDbm: -68 };
      if (channel === 2) return { channel, eid, online: true, sensorType: 1, sensorModel: 'WHT20-N', temperatureC: 11.8, voltageMv: 2540, rssiDbm: -74 };
      if (channel === 3) return { channel, eid, online: true, sensorType: 1, sensorModel: 'WHT20-N', temperatureC: 12.1, voltageMv: 2410, rssiDbm: -79 };
      if (channel === 4) return { channel, eid, online: true, sensorType: 1, sensorModel: 'WHT20-N', temperatureC: 29.4, voltageMv: 3010, rssiDbm: -65 };
      if (channel === 5) return { channel, eid, online: true, sensorType: 1, sensorModel: 'WHT20-N', temperatureC: 30.1, voltageMv: 2990, rssiDbm: -66 };
      if (channel === 6) return { channel, eid, online: true, sensorType: 1, sensorModel: 'WHT20-N', temperatureC: 23.2, voltageMv: 2890, rssiDbm: -71 };
      if (channel === 7) return { channel, eid, online: true, sensorType: 1, sensorModel: 'WHT20-N', temperatureC: 22.7, voltageMv: 2910, rssiDbm: -70 };
      if (channel === 8) return { channel, eid, online: false, sensorType: 1, sensorModel: 'WHT20-N', temperatureC: null, voltageMv: null, rssiDbm: null };
      return {
        channel,
        eid,
        online: true,
        sensorType: 1,
        sensorModel: 'WHT20-N',
        temperatureC: Number((18.5 + (channel % 7) * 1.1).toFixed(1)),
        voltageMv: 2920 + (channel % 5) * 35,
        rssiDbm: -64 - (channel % 8) * 2,
      };
    });

    const created: Json = {
      params: {
        modbusId: unitId,
        baudRateCode: 3,
        offLineTime: 10,
        dataUplinkCycle: 10,
        localNet: 1,
        timeMark: 1,
        rfTxPower: 20,
        rfFrequency: 433,
        rfBandWidth: 0,
        rfSf: 9,
        rfLeadCode: 8,
        txTimeout: 5,
        rxTimeout: 5,
        rssiOut: 1,
      },
      slots,
      channels,
      recentAudits: [
        {
          id: '01910000-0000-7000-8000-000000000801',
          unitId,
          actorId: MY_ID,
          operation: 'WRITE_PARAMS',
          requestId: '01910000-0000-7000-8000-000000000802',
          outcome: 'APPLIED',
          reason: '松雅轩 1 号无线集中器初始化巡检参数',
          diff: { dataUplinkCycle: { before: 15, after: 10 } },
          occurredAt: new Date(Date.parse(now) - 3_600_000).toISOString(),
        },
      ],
      seq: 1,
    };
    this.concentratorStates.set(key, created);
    return created;
  }

  private concentrators(
    method: string,
    path: string,
    body: Json | null,
    csrfToken: string | undefined,
    now: string,
  ): { status?: number; body: unknown } | undefined {
    const match = path.match(/^\/api\/v1\/gateways\/([^/]+)\/concentrators\/([^/]+)\/(status|params|eids)$/);
    if (!match) return undefined;

    const gatewayId = decodeURIComponent(match[1]!);
    const unitId = Number(decodeURIComponent(match[2]!));
    const action = match[3]!;
    const refuse = (status: number, code: string, detail: string) => ({
      status,
      body: { type: 'about:blank', title: detail, status, detail, instance: path, code, traceId: '0'.repeat(32), retryable: false },
    });

    const gatewayDevice = (this.assetModel.devices as Json[]).find((d) => d.id === gatewayId && d.deviceType === 'GATEWAY');
    if (!gatewayDevice) return refuse(404, 'RESOURCE_NOT_FOUND', 'Gateway not found');
    if (!Number.isInteger(unitId) || unitId < 1 || unitId > 247) {
      return refuse(400, 'CONCENTRATOR_REQUEST_INVALID', 'Invalid concentrator unit ID');
    }
    if (new Set([2, 3, 4, 5, 10, 31]).has(unitId)) {
      return refuse(409, 'CONCENTRATOR_UID_PROTECTED', 'Protected RS485 unit ID');
    }

    const activePrincipal = this.principalOverride ?? principal;
    const caps = new Set<string>(activePrincipal.authorization?.capabilities ?? []);
    if (method === 'GET' && !caps.has('device.read')) {
      return refuse(403, 'FORBIDDEN', 'device.read required');
    }
    if (method === 'PUT' && (!caps.has('device.write') || !csrfToken)) {
      return refuse(403, 'FORBIDDEN', 'device.write and CSRF token required');
    }

    const state = this.getOrInitConcentratorState(gatewayId, unitId, now);
    state.seq += 1;
    const reqSuffix = String(state.seq).padStart(12, '0');
    const requestId = `01910000-0000-7000-8000-${reqSuffix}`;

    if (method === 'GET' && action === 'status') {
      return {
        body: {
          gatewayId,
          unitId,
          respondedAt: now,
          params: state.params,
          channels: state.channels,
          recentAudits: state.recentAudits,
        },
      };
    }

    if (method === 'GET' && action === 'eids') {
      return {
        body: {
          gatewayId,
          unitId,
          respondedAt: now,
          slots: state.slots,
          recentAudits: state.recentAudits,
        },
      };
    }

    if (method === 'PUT' && action === 'params') {
      const patch = body?.params ?? {};
      const reason = String(body?.reason ?? '').trim();
      if (!reason || Object.keys(patch).length === 0) {
        return refuse(400, 'CONCENTRATOR_REQUEST_INVALID', 'Invalid params patch or empty reason');
      }
      if (patch.modbusId !== undefined && new Set([2, 3, 4, 5, 10, 31]).has(Number(patch.modbusId))) {
        return refuse(409, 'CONCENTRATOR_UID_PROTECTED', 'Protected RS485 modbusId');
      }
      if (this.offlineGateways.has(gatewayId)) {
        if (body?.stageIfOffline !== true) {
          return refuse(503, 'CONCENTRATOR_TRANSPORT_UNAVAILABLE', 'Gateway remote transport is offline');
        }
        const shadow = this.getOrInitConfigShadow(gatewayId);
        const currentDesired = shadow.desired ?? {
          desiredRevision: 0,
          pointMappings: [],
          samplingPolicies: [],
          concentratorConfigs: {},
          updatedBy: MY_ID,
          reason: 'initial stage',
          createdAt: now,
          updatedAt: now,
        };
        const unitKey = String(unitId);
        const existingUnit = currentDesired.concentratorConfigs?.[unitKey] ?? {};
        const stagedParams = { ...state.params, ...patch };
        const nextDesiredRev = Number(currentDesired.desiredRevision) + 1;
        this.configShadows.set(gatewayId, {
          ...shadow,
          syncStatus: 'PENDING_SYNC',
          desired: {
            ...currentDesired,
            desiredRevision: nextDesiredRev,
            concentratorConfigs: {
              ...currentDesired.concentratorConfigs,
              [unitKey]: { ...existingUnit, params: stagedParams },
            },
            updatedBy: MY_ID,
            reason,
            updatedAt: now,
          },
        });
        const audit = {
          id: `01910000-1000-7000-8000-${reqSuffix}`,
          unitId,
          actorId: MY_ID,
          operation: 'WRITE_PARAMS',
          requestId,
          outcome: 'STAGED_SHADOW',
          reason,
          diff: patch,
          occurredAt: now,
        };
        state.recentAudits = [audit, ...state.recentAudits].slice(0, 20);
        return {
          body: {
            gatewayId,
            unitId,
            requestId,
            writtenCount: Object.keys(patch).length,
            params: state.params,
            audit,
            staged: true,
            desiredRevision: nextDesiredRev,
          },
        };
      }
      const writtenCount = Object.keys(patch).length;
      state.params = { ...state.params, ...patch };
      const nextUnitId = Number(state.params.modbusId ?? unitId);
      const audit = {
        id: `01910000-1000-7000-8000-${reqSuffix}`,
        unitId: nextUnitId,
        actorId: MY_ID,
        operation: 'WRITE_PARAMS',
        requestId,
        outcome: 'APPLIED',
        reason,
        diff: patch,
        occurredAt: now,
      };
      state.recentAudits = [audit, ...state.recentAudits].slice(0, 20);
      if (nextUnitId !== unitId) {
        this.concentratorStates.delete(`${gatewayId}:${unitId}`);
        this.concentratorStates.set(`${gatewayId}:${nextUnitId}`, state);
      }
      return {
        body: {
          gatewayId,
          unitId: nextUnitId,
          requestId,
          writtenCount,
          params: state.params,
          audit,
        },
      };
    }

    if (method === 'PUT' && action === 'eids') {
      const nextSlots = body?.slots;
      const reason = String(body?.reason ?? '').trim();
      if (!Array.isArray(nextSlots) || nextSlots.length !== 200 || !reason) {
        return refuse(400, 'CONCENTRATOR_REQUEST_INVALID', 'Invalid slots or empty reason');
      }
      const seen = new Set<number>();
      for (const entry of nextSlots) {
        const eid = Number(entry.eid);
        if (eid > 0) {
          if (seen.has(eid)) {
            return refuse(422, 'CONCENTRATOR_EID_DUPLICATE', `Duplicate non-zero EID ${eid}`);
          }
          seen.add(eid);
        }
      }
      if (this.offlineGateways.has(gatewayId)) {
        if (body?.stageIfOffline !== true) {
          return refuse(503, 'CONCENTRATOR_TRANSPORT_UNAVAILABLE', 'Gateway remote transport is offline');
        }
        const shadow = this.getOrInitConfigShadow(gatewayId);
        const currentDesired = shadow.desired ?? {
          desiredRevision: 0,
          pointMappings: [],
          samplingPolicies: [],
          concentratorConfigs: {},
          updatedBy: MY_ID,
          reason: 'initial stage',
          createdAt: now,
          updatedAt: now,
        };
        const unitKey = String(unitId);
        const existingUnit = currentDesired.concentratorConfigs?.[unitKey] ?? {};
        const stagedSlots = nextSlots.map((entry: Json) => ({ slot: Number(entry.slot), eid: Number(entry.eid) }));
        const nextDesiredRev = Number(currentDesired.desiredRevision) + 1;
        this.configShadows.set(gatewayId, {
          ...shadow,
          syncStatus: 'PENDING_SYNC',
          desired: {
            ...currentDesired,
            desiredRevision: nextDesiredRev,
            concentratorConfigs: {
              ...currentDesired.concentratorConfigs,
              [unitKey]: { ...existingUnit, eids: stagedSlots },
            },
            updatedBy: MY_ID,
            reason,
            updatedAt: now,
          },
        });
        const audit = {
          id: `01910000-2000-7000-8000-${reqSuffix}`,
          unitId,
          actorId: MY_ID,
          operation: 'WRITE_EIDS',
          requestId,
          outcome: 'STAGED_SHADOW',
          reason,
          diff: { staged: true },
          occurredAt: now,
        };
        state.recentAudits = [audit, ...state.recentAudits].slice(0, 20);
        return {
          body: {
            gatewayId,
            unitId,
            requestId,
            updatedSlots: 0,
            chunkCount: 0,
            slots: state.slots,
            audit,
            staged: true,
            desiredRevision: nextDesiredRev,
          },
        };
      }
      let updatedSlots = 0;
      let chunkCount = 0;
      let inChunk = false;
      let runLen = 0;
      for (let i = 0; i < 200; i += 1) {
        const prev = state.slots[i]!.eid;
        const next = Number(nextSlots[i]!.eid);
        if (prev !== next) {
          updatedSlots += 1;
          if (!inChunk || runLen >= 20) {
            chunkCount += 1;
            inChunk = true;
            runLen = 1;
          } else {
            runLen += 1;
          }
        } else {
          inChunk = false;
          runLen = 0;
        }
      }
      state.slots = nextSlots.map((entry: Json) => ({ slot: Number(entry.slot), eid: Number(entry.eid) }));
      state.channels = state.channels.map((ch: Json) => {
        const updatedSlot = state.slots.find((s: Json) => s.slot === ch.channel);
        return updatedSlot ? { ...ch, eid: updatedSlot.eid } : ch;
      });
      const audit = {
        id: `01910000-2000-7000-8000-${reqSuffix}`,
        unitId,
        actorId: MY_ID,
        operation: 'WRITE_EIDS',
        requestId,
        outcome: 'APPLIED',
        reason,
        diff: { updatedSlots, chunkCount },
        occurredAt: now,
      };
      state.recentAudits = [audit, ...state.recentAudits].slice(0, 20);
      return {
        body: {
          gatewayId,
          unitId,
          requestId,
          updatedSlots,
          chunkCount,
          slots: state.slots,
          audit,
        },
      };
    }

    return undefined;
  }

  private summarizeOtaCampaign(campaign: Json): Json {
    const tasks: Json[] = campaign.tasks ?? [];
    let pendingCount = 0;
    let inProgressCount = 0;
    let succeededCount = 0;
    let failedCount = 0;
    let rolledBackCount = 0;
    let cancelledCount = 0;

    for (const t of tasks) {
      if (t.stage === 'PENDING') pendingCount += 1;
      else if (t.stage === 'SUCCEEDED') succeededCount += 1;
      else if (t.stage === 'FAILED') failedCount += 1;
      else if (t.stage === 'ROLLED_BACK') rolledBackCount += 1;
      else if (t.stage === 'CANCELLED') cancelledCount += 1;
      else inProgressCount += 1;
    }

    const totalCount = tasks.length;
    const completedFailureNumerator = failedCount + rolledBackCount;
    const failureRatePct = totalCount > 0 ? Math.round((completedFailureNumerator * 100) / totalCount) : 0;

    const { package: _pkg, tasks: _tasks, ...summaryFields } = campaign;
    return {
      ...summaryFields,
      totalCount,
      pendingCount,
      inProgressCount,
      succeededCount,
      failedCount,
      rolledBackCount,
      cancelledCount,
      failureRatePct,
    };
  }

  private detailOfOtaCampaign(campaign: Json): Json {
    const summary = this.summarizeOtaCampaign(campaign);
    const pkg = this.otaPackagesState.find((item) => item.id === campaign.packageId) ?? this.otaPackagesState[0]!;
    return {
      ...summary,
      package: pkg,
      tasks: campaign.tasks ?? [],
    };
  }

  private otaRoutes(
    method: string,
    path: string,
    query: URLSearchParams,
    body: Json | null,
    csrfToken: string | undefined,
    now: string,
  ): { status?: number; body: unknown } | undefined {
    if (!path.startsWith('/api/v1/ota/')) return undefined;

    const refuse = (status: number, code: string, detail: string) => ({
      status,
      body: { type: 'about:blank', title: detail, status, detail, instance: path, code, traceId: '0'.repeat(32), retryable: false },
    });

    const activePrincipal = this.principalOverride ?? principal;
    const expectedCsrf = activePrincipal.session?.csrfToken ?? principal.session.csrfToken;
    const caps = new Set<string>(activePrincipal.authorization?.capabilities ?? []);

    if (method === 'GET' && !caps.has('device.read')) {
      return refuse(403, 'CREDENTIAL_FORBIDDEN', 'device.read required');
    }
    if (method === 'POST') {
      if (!caps.has('device.write')) {
        return refuse(403, 'CREDENTIAL_FORBIDDEN', 'device.write required');
      }
      if (!csrfToken || csrfToken !== expectedCsrf) {
        return refuse(403, 'CSRF_INVALID', 'CSRF token required');
      }
    }

    if (method === 'GET' && path === '/api/v1/ota/packages') {
      const component = query.get('component');
      const targetArch = query.get('targetArch');
      const status = query.get('status');
      const items = this.otaPackagesState.filter((pkg) =>
        (!component || pkg.component === component)
        && (!targetArch || pkg.targetArch === targetArch)
        && (!status || pkg.status === status),
      );
      return { body: { items } };
    }

    if (method === 'POST' && path === '/api/v1/ota/packages') {
      const fields: Record<string, string> = body?.fields ?? {};
      const file = body?.file as { fileName: string; fileSizeBytes: number; sha256: string } | undefined;
      if (!file || file.fileSizeBytes <= 0) {
        return refuse(400, 'OTA_REQUEST_INVALID', 'multipart file field is required');
      }
      if (file.fileSizeBytes > 64 * 1024 * 1024) {
        return refuse(413, 'OTA_PACKAGE_TOO_LARGE', 'package exceeds 64 MiB limit');
      }
      const expectedSha = (fields.expectedSha256 ?? '').trim().toLowerCase();
      if (expectedSha && expectedSha !== file.sha256) {
        return refuse(422, 'OTA_CHECKSUM_MISMATCH', 'uploaded binary sha256 does not match expectedSha256');
      }
      const version = (fields.version ?? '').trim();
      const component = (fields.component ?? 'EDGE_GATEWAY').trim();
      const targetArch = (fields.targetArch ?? 'armv7l').trim();
      if (!version || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
        return refuse(422, 'OTA_INVALID', 'version must be valid SemVer');
      }
      if (this.otaPackagesState.some((pkg) => pkg.component === component && pkg.version === version && pkg.targetArch === targetArch)) {
        return refuse(409, 'OTA_CONFLICT', 'package version already exists for this component and arch');
      }
      const hwRaw = (fields.hardwareModels ?? '').trim();
      const hardwareModels = hwRaw ? hwRaw.split(/[\s,]+/).filter(Boolean) : [];
      const seq = this.otaPackageSeq++;
      const created: Json = {
        id: `01995000-0000-7000-8000-${String(seq).padStart(12, '0')}`,
        tenantId: activePrincipal.context.tenantId,
        component,
        version,
        targetOs: 'linux',
        targetArch,
        hardwareModels,
        minCompatibleVersion: (fields.minCompatibleVersion ?? '').trim() || null,
        fileName: file.fileName || `edge-gateway-${version}.tar.gz`,
        fileSizeBytes: file.fileSizeBytes,
        sha256: file.sha256,
        signatureAlg: 'ED25519',
        signingKeyId: (fields.signingKeyId ?? '').trim() || 'platform-ota-key-1',
        signatureB64: (fields.signatureB64 ?? '').trim() || 'cGxhdGZvcm0tb3RhLXNpZ25hdHVyZS1lMmU=',
        releaseNotes: (fields.releaseNotes ?? '').trim(),
        status: 'ACTIVE',
        uploadedBy: activePrincipal.principalId ?? MY_ID,
        createdAt: now,
        updatedAt: now,
      };
      this.otaPackagesState.unshift(created);
      return { status: 201, body: created };
    }

    if (method === 'GET' && path === '/api/v1/ota/campaigns') {
      const status = query.get('status');
      const items = this.otaCampaignsState
        .filter((campaign) => !status || campaign.status === status)
        .map((campaign) => this.summarizeOtaCampaign(campaign));
      return { body: { items } };
    }

    if (method === 'POST' && path === '/api/v1/ota/campaigns') {
      const pkg = this.otaPackagesState.find((item) => item.id === body?.packageId);
      if (!pkg) return refuse(404, 'OTA_NOT_FOUND', 'OTA package not found');
      const targetSiteIds: string[] = Array.isArray(body?.targetSiteIds) && body.targetSiteIds.length > 0
        ? body.targetSiteIds
        : this.sites.map((s) => s.id);
      const targetTags: Record<string, string> = body?.targetTags ?? {};
      const gateways = (this.assetModel.devices as Json[]).filter((d) => d.deviceType === 'GATEWAY' && d.status === 'ACTIVE' && targetSiteIds.includes(d.siteId));
      if (gateways.length === 0) {
        return refuse(422, 'OTA_NO_TARGETS', 'No active gateways match target scope');
      }
      const seq = this.otaCampaignSeq++;
      const campaignId = `01995100-0000-7000-8000-${String(seq).padStart(12, '0')}`;
      const canaryPct = Number(body?.canaryPercent ?? 20);
      const canaryCount = Math.max(1, Math.ceil((gateways.length * canaryPct) / 100));
      const tasks: Json[] = gateways.map((gw, idx) => {
        const isCanary = idx < canaryCount;
        const taskSeq = this.otaTaskSeq++;
        return {
          id: `01995200-0000-7000-8000-${String(taskSeq).padStart(12, '0')}`,
          tenantId: activePrincipal.context.tenantId,
          campaignId,
          packageId: pkg.id,
          gatewayId: gw.id,
          siteId: gw.siteId,
          gatewayCode: gw.code,
          gatewayName: gw.displayName,
          gatewayOnline: true,
          wave: isCanary ? 'CANARY' : 'ROLLOUT',
          desiredAction: 'APPLY',
          stage: isCanary ? 'DOWNLOADING' : 'PENDING',
          progressPct: isCanary ? 45 : 0,
          currentVersion: '1.4.0',
          targetVersion: pkg.version,
          errorCode: null,
          errorMessage: null,
          dispatchedAt: isCanary ? now : null,
          lastReportedAt: isCanary ? now : null,
          finishedAt: null,
          createdAt: now,
          updatedAt: now,
        };
      });
      // Add a second rollout node so wave UI and pause/rollback actions exercise multi-node state.
      const extraTaskSeq = this.otaTaskSeq++;
      tasks.push({
        id: `01995200-0000-7000-8000-${String(extraTaskSeq).padStart(12, '0')}`,
        tenantId: activePrincipal.context.tenantId,
        campaignId,
        packageId: pkg.id,
        gatewayId: '018f3e00-4000-7000-8000-000000000102',
        siteId: targetSiteIds[0] ?? SITE_ID,
        gatewayCode: 'eg8200-commercial-003',
        gatewayName: 'EG8200-COMMERCIAL-003',
        gatewayOnline: false,
        wave: 'ROLLOUT',
        desiredAction: 'APPLY',
        stage: 'PENDING',
        progressPct: 0,
        currentVersion: '1.4.0',
        targetVersion: pkg.version,
        errorCode: null,
        errorMessage: null,
        dispatchedAt: null,
        lastReportedAt: null,
        finishedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      const createdCampaign: Json = {
        id: campaignId,
        tenantId: activePrincipal.context.tenantId,
        name: String(body?.name ?? '').trim(),
        packageId: pkg.id,
        packageVersion: pkg.version,
        component: pkg.component,
        targetOs: pkg.targetOs,
        targetArch: pkg.targetArch,
        targetSiteIds,
        targetTags,
        canaryPercent: canaryPct,
        failureRateThresholdPct: Number(body?.failureRateThresholdPct ?? 20),
        healthCheckTimeoutSec: Number(body?.healthCheckTimeoutSec ?? 180),
        autoPromoteRollout: Boolean(body?.autoPromoteRollout ?? true),
        status: 'CANARY_RUNNING',
        pauseReason: null,
        reason: String(body?.reason ?? '').trim(),
        createdBy: activePrincipal.principalId ?? MY_ID,
        updatedBy: activePrincipal.principalId ?? MY_ID,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        tasks,
      };
      this.otaCampaignsState.unshift(createdCampaign);
      return { status: 201, body: this.detailOfOtaCampaign(createdCampaign) };
    }

    const detailMatch = path.match(/^\/api\/v1\/ota\/campaigns\/([^/]+)$/);
    if (method === 'GET' && detailMatch) {
      const id = decodeURIComponent(detailMatch[1]!);
      const campaign = this.otaCampaignsState.find((item) => item.id === id);
      if (!campaign) return refuse(404, 'OTA_NOT_FOUND', 'OTA campaign not found');
      return { body: this.detailOfOtaCampaign(campaign) };
    }

    const actionMatch = path.match(/^\/api\/v1\/ota\/campaigns\/([^/]+)\/(pause|resume|rollback)$/);
    if (method === 'POST' && actionMatch) {
      const id = decodeURIComponent(actionMatch[1]!);
      const op = actionMatch[2]!;
      const campaign = this.otaCampaignsState.find((item) => item.id === id);
      if (!campaign) return refuse(404, 'OTA_NOT_FOUND', 'OTA campaign not found');

      if (op === 'pause') {
        if (campaign.status !== 'CANARY_RUNNING' && campaign.status !== 'ROLLOUT_RUNNING') {
          return refuse(409, 'OTA_CONFLICT', 'Campaign is not running');
        }
        campaign.status = 'PAUSED';
        campaign.pauseReason = 'MANUAL_PAUSE';
        campaign.updatedAt = now;
        campaign.updatedBy = activePrincipal.principalId ?? MY_ID;
        return { body: this.detailOfOtaCampaign(campaign) };
      }

      if (op === 'resume') {
        if (campaign.status !== 'PAUSED') {
          return refuse(409, 'OTA_CONFLICT', 'Campaign is not paused');
        }
        const tasks: Json[] = campaign.tasks ?? [];
        let hasRollout = false;
        for (const t of tasks) {
          if (t.wave === 'ROLLOUT' && t.stage === 'PENDING') {
            t.stage = 'DISPATCHED';
            t.progressPct = 15;
            t.dispatchedAt = now;
            t.updatedAt = now;
            hasRollout = true;
          } else if (t.wave === 'CANARY' && t.stage === 'DOWNLOADING') {
            t.stage = 'SUCCEEDED';
            t.progressPct = 100;
            t.currentVersion = t.targetVersion;
            t.finishedAt = now;
            t.updatedAt = now;
          }
        }
        campaign.status = hasRollout ? 'ROLLOUT_RUNNING' : 'CANARY_RUNNING';
        campaign.pauseReason = null;
        campaign.updatedAt = now;
        campaign.updatedBy = activePrincipal.principalId ?? MY_ID;
        return { body: this.detailOfOtaCampaign(campaign) };
      }

      if (op === 'rollback') {
        if (campaign.status === 'ROLLED_BACK') {
          return refuse(409, 'OTA_CONFLICT', 'Campaign already rolled back');
        }
        for (const t of campaign.tasks ?? []) {
          if (t.stage === 'PENDING') {
            t.stage = 'CANCELLED';
            t.updatedAt = now;
          } else if (t.stage !== 'CANCELLED' && t.stage !== 'ROLLED_BACK') {
            t.desiredAction = 'ROLLBACK';
            t.stage = 'ROLLED_BACK';
            t.progressPct = 100;
            t.updatedAt = now;
          }
        }
        campaign.status = 'ROLLED_BACK';
        campaign.pauseReason = null;
        campaign.updatedAt = now;
        campaign.completedAt = now;
        campaign.updatedBy = activePrincipal.principalId ?? MY_ID;
        return { body: this.detailOfOtaCampaign(campaign) };
      }
    }

    return undefined;
  }
}

// As the owner totals them: a day several measures verified counts once, with the plant's electricity once.
function totalsOf(days: Json[]): Json {
  const sum = (key: string) => days.reduce((total, day) => total + day[key], 0);
  const plant = new Map<string, number>();
  for (const day of days) plant.set(day.day, Math.max(plant.get(day.day) ?? 0, day.plantKWh));
  return {
    days: plant.size, unpricedHours: sum('unpricedHours'), adjustedBaselineKWh: sum('adjustedBaselineKWh'), actualKWh: sum('actualKWh'),
    avoidedKWh: sum('avoidedKWh'), avoidedCost: sum('avoidedCost'), plantKWh: Array.from(plant.values()).reduce((total, kwh) => total + kwh, 0),
  };
}

function bodyOf(request: Request): Json | null {
  const data = request.postData();
  return data ? JSON.parse(data) as Json : null;
}

function requestPayloadOf(request: Request): Json | null {
  const ct = request.headers()['content-type'] ?? '';
  if (!ct.toLowerCase().includes('multipart/form-data')) {
    return bodyOf(request);
  }
  const boundaryMatch = ct.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2];
  const raw = request.postDataBuffer();
  if (!boundary || !raw) {
    return { fields: {}, recorded: { multipart: true } };
  }
  const delimiter = Buffer.from(`--${boundary}`);
  const fields: Record<string, string> = {};
  let uploadedFile: { fileName: string; fileSizeBytes: number; sha256: string } | undefined;

  let cursor = raw.indexOf(delimiter);
  while (cursor !== -1) {
    const afterDelim = cursor + delimiter.length;
    if (raw.subarray(afterDelim, afterDelim + 2).toString() === '--') break;
    const partStart = raw[afterDelim] === 0x0d && raw[afterDelim + 1] === 0x0a ? afterDelim + 2 : afterDelim;
    const nextCursor = raw.indexOf(delimiter, partStart);
    if (nextCursor === -1) break;
    let partEnd = nextCursor;
    if (partEnd >= 2 && raw[partEnd - 2] === 0x0d && raw[partEnd - 1] === 0x0a) {
      partEnd -= 2;
    }
    const headerEnd = raw.indexOf('\r\n\r\n', partStart);
    if (headerEnd !== -1 && headerEnd < partEnd) {
      const headersText = raw.subarray(partStart, headerEnd).toString('utf8');
      const contentBuf = raw.subarray(headerEnd + 4, partEnd);
      const nameMatch = headersText.match(/name="([^"]+)"/i);
      const fileMatch = headersText.match(/filename="([^"]*)"/i);
      const fieldName = nameMatch?.[1];
      if (fieldName) {
        if (fileMatch) {
          uploadedFile = {
            fileName: fileMatch[1] || 'upload.bin',
            fileSizeBytes: contentBuf.length,
            sha256: createHash('sha256').update(contentBuf).digest('hex'),
          };
        } else {
          fields[fieldName] = contentBuf.toString('utf8');
        }
      }
    }
    cursor = nextCursor;
  }

  return {
    fields,
    file: uploadedFile,
    recorded: {
      fields,
      fileName: uploadedFile?.fileName ?? null,
      fileSizeBytes: uploadedFile?.fileSizeBytes ?? 0,
      sha256: uploadedFile?.sha256 ?? null,
    },
  };
}

function isValidModbusTcpEndpoint(endpoint: string): boolean {
  if (!endpoint || endpoint.length > 256 || /\s/.test(endpoint)) return false;
  let host: string;
  let portStr: string;
  if (endpoint.startsWith('[')) {
    const closeBracket = endpoint.indexOf(']');
    if (closeBracket <= 1 || endpoint[closeBracket + 1] !== ':') return false;
    host = endpoint.slice(1, closeBracket);
    portStr = endpoint.slice(closeBracket + 2);
    if (host.includes('[') || host.includes('/')) return false;
  } else {
    const colonIdx = endpoint.lastIndexOf(':');
    if (colonIdx <= 0) return false;
    host = endpoint.slice(0, colonIdx);
    portStr = endpoint.slice(colonIdx + 1);
    if (host.includes(':') || host.includes('/')) return false;
  }
  if (!/^[1-9]\d{0,4}$/.test(portStr)) return false;
  const port = Number(portStr);
  return port >= 1 && port <= 65535;
}

function compareAscii(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function normalizeZeroFloat(value: number): number {
  return value === 0 ? 0 : value;
}

function compareCanonicalRegisters(left: Json, right: Json): number {
  const byPoint = compareAscii(String(left.pointCode ?? ''), String(right.pointCode ?? ''));
  if (byPoint !== 0) return byPoint;
  if (Number(left.address) !== Number(right.address)) return Number(left.address) - Number(right.address);
  if (Number(left.functionCode) !== Number(right.functionCode)) {
    return Number(left.functionCode) - Number(right.functionCode);
  }
  return compareAscii(String(left.rawType ?? ''), String(right.rawType ?? ''));
}

function areEnumMapsEqual(left: unknown, right: unknown): boolean {
  const leftObj = left && typeof left === 'object' && !Array.isArray(left) ? (left as Record<string, unknown>) : {};
  const rightObj = right && typeof right === 'object' && !Array.isArray(right) ? (right as Record<string, unknown>) : {};
  const leftKeys = Object.keys(leftObj);
  const rightKeys = Object.keys(rightObj);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => leftObj[key] === rightObj[key]);
}

function isValidOpcuaShadowEndpoint(endpoint: string): boolean {
  try {
    const parsed = new URL(endpoint);
    return parsed.protocol.toLowerCase() === 'opc.tcp:' && isValidModbusTcpEndpoint(parsed.host);
  } catch {
    return false;
  }
}

function canonicalShadowOpcuaNodeId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  let ns = 0;
  let rest = trimmed;
  if (rest.startsWith('ns=')) {
    const semi = rest.indexOf(';');
    if (semi <= 3 || semi === rest.length - 1) return null;
    const nsStr = rest.slice(3, semi);
    if (!/^\d+$/.test(nsStr)) return null;
    ns = Number(nsStr);
    if (!Number.isInteger(ns) || ns < 0 || ns > 65535) return null;
    rest = rest.slice(semi + 1);
  }
  if (rest.length < 3 || rest[1] !== '=') return null;
  const kind = rest[0];
  const body = rest.slice(2);
  if (kind === 'i' && /^(?:0|[1-9]\d*)$/.test(body) && Number(body) <= 4_294_967_295) {
    return `ns=${ns};i=${Number(body)}`;
  }
  if (kind === 's' && body.length > 0 && [...body].length <= 256) {
    return `ns=${ns};s=${body}`;
  }
  if (kind === 'g' && /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(body)) {
    return `ns=${ns};g=${body.toLowerCase()}`;
  }
  if (kind === 'b') {
    try {
      const bin = atob(body);
      if (bin.length > 0 && bin.length <= 256) return `ns=${ns};b=${btoa(bin)}`;
    } catch {
      return null;
    }
  }
  return null;
}

function isShadowHardRealtimePoint(pointCode: string, semanticChannel: unknown, safetyBoundary: unknown): boolean {
  if (safetyBoundary === 'HARD_REALTIME_SAFETY') return true;
  const joined = `${pointCode} ${typeof semanticChannel === 'string' ? semanticChannel : ''}`.toLowerCase();
  return /(?:estop|e_stop|plc_emergency|fire_interlock|safety_trip|hard_trip|freezestat|freeze_protect|hard_realtime)/.test(joined);
}

function areCanonicalDriverConfigsEqual(left: Json, right: Json): boolean {
  const leftRegs = Array.isArray(left.registers) ? [...left.registers].sort(compareCanonicalRegisters) : [];
  const rightRegs = Array.isArray(right.registers) ? [...right.registers].sort(compareCanonicalRegisters) : [];
  if (
    left.deviceKey !== right.deviceKey ||
    left.driverType !== right.driverType ||
    left.endpoint !== right.endpoint ||
    (left.unitId ?? 0) !== (right.unitId ?? 0) ||
    (left.capabilityProfile ?? '') !== (right.capabilityProfile ?? '') ||
    left.timeoutMs !== right.timeoutMs ||
    left.retries !== right.retries ||
    leftRegs.length !== rightRegs.length
  ) {
    return false;
  }
  for (let i = 0; i < leftRegs.length; i += 1) {
    const a = leftRegs[i]!;
    const b = rightRegs[i]!;
    if (
      a.pointCode !== b.pointCode ||
      (a.semanticChannel ?? '') !== (b.semanticChannel ?? '') ||
      a.functionCode !== b.functionCode ||
      (a.writeFunctionCode ?? undefined) !== (b.writeFunctionCode ?? undefined) ||
      a.address !== b.address ||
      a.registerCount !== b.registerCount ||
      a.rawType !== b.rawType ||
      a.byteOrder !== b.byteOrder ||
      a.wordOrder !== b.wordOrder ||
      (a.bitIndex ?? undefined) !== (b.bitIndex ?? undefined) ||
      normalizeZeroFloat(Number(a.scale)) !== normalizeZeroFloat(Number(b.scale)) ||
      normalizeZeroFloat(Number(a.offset)) !== normalizeZeroFloat(Number(b.offset)) ||
      a.pollPriority !== b.pollPriority ||
      !areEnumMapsEqual(a.enumMap, b.enumMap)
    ) {
      return false;
    }
  }
  const leftBac = left.bacnet as Json | undefined;
  const rightBac = right.bacnet as Json | undefined;
  if (Boolean(leftBac) !== Boolean(rightBac)) return false;
  if (leftBac && rightBac) {
    if (
      leftBac.deviceInstance !== rightBac.deviceInstance ||
      (leftBac.networkNumber ?? 0) !== (rightBac.networkNumber ?? 0) ||
      (leftBac.covLifetimeSeconds ?? 0) !== (rightBac.covLifetimeSeconds ?? 0) ||
      (leftBac.writePriority ?? 8) !== (rightBac.writePriority ?? 8)
    ) {
      return false;
    }
    const lObjs = [...(leftBac.objects ?? [])].sort((a: Json, b: Json) => compareAscii(String(a.pointCode), String(b.pointCode)));
    const rObjs = [...(rightBac.objects ?? [])].sort((a: Json, b: Json) => compareAscii(String(a.pointCode), String(b.pointCode)));
    if (lObjs.length !== rObjs.length) return false;
    for (let i = 0; i < lObjs.length; i += 1) {
      const a = lObjs[i]!;
      const b = rObjs[i]!;
      if (
        a.pointCode !== b.pointCode ||
        a.objectType !== b.objectType ||
        a.objectInstance !== b.objectInstance ||
        (a.propertyId ?? 85) !== (b.propertyId ?? 85) ||
        Boolean(a.writable) !== Boolean(b.writable) ||
        Boolean(a.covSubscribe) !== Boolean(b.covSubscribe) ||
        a.pollPriority !== b.pollPriority ||
        !areEnumMapsEqual(a.enumMap, b.enumMap)
      ) {
        return false;
      }
    }
  }
  const leftUa = left.opcua as Json | undefined;
  const rightUa = right.opcua as Json | undefined;
  if (Boolean(leftUa) !== Boolean(rightUa)) return false;
  if (leftUa && rightUa) {
    if (
      leftUa.securityPolicy !== rightUa.securityPolicy ||
      leftUa.securityMode !== rightUa.securityMode ||
      (leftUa.authMode ?? 'ANONYMOUS') !== (rightUa.authMode ?? 'ANONYMOUS') ||
      (leftUa.username ?? '') !== (rightUa.username ?? '') ||
      (leftUa.credentialRef ?? '') !== (rightUa.credentialRef ?? '') ||
      (leftUa.subscriptionIntervalMs ?? 1000) !== (rightUa.subscriptionIntervalMs ?? 1000)
    ) {
      return false;
    }
    const lNodes = [...(leftUa.nodes ?? [])].sort((a: Json, b: Json) => compareAscii(String(a.pointCode), String(b.pointCode)));
    const rNodes = [...(rightUa.nodes ?? [])].sort((a: Json, b: Json) => compareAscii(String(a.pointCode), String(b.pointCode)));
    if (lNodes.length !== rNodes.length) return false;
    for (let i = 0; i < lNodes.length; i += 1) {
      const a = lNodes[i]!;
      const b = rNodes[i]!;
      if (
        a.pointCode !== b.pointCode ||
        a.nodeId !== b.nodeId ||
        Boolean(a.writable) !== Boolean(b.writable) ||
        Boolean(a.subscribe) !== Boolean(b.subscribe) ||
        a.pollPriority !== b.pollPriority
      ) {
        return false;
      }
    }
  }
  return true;
}

function areAutonomyPoliciesEqual(left: Json, right: Json): boolean {
  return (
    left.enabled === right.enabled &&
    left.offlineGraceSeconds === right.offlineGraceSeconds &&
    left.defaultChilledWaterSupplySetpointC === right.defaultChilledWaterSupplySetpointC &&
    left.defaultPumpFrequencyHz === right.defaultPumpFrequencyHz &&
    left.minPumpFrequencyHz === right.minPumpFrequencyHz &&
    left.maxPumpFrequencyHz === right.maxPumpFrequencyHz &&
    left.minRunSeconds === right.minRunSeconds &&
    left.minStopSeconds === right.minStopSeconds &&
    left.snapshotIntervalSeconds === right.snapshotIntervalSeconds
  );
}

function isValidCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [year, month, day] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(year!, month! - 1, day!));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month! - 1 &&
    utc.getUTCDate() === day
  );
}

function intervalsOverlap(
  startA: string,
  endA: string | null,
  startB: string,
  endB: string | null,
): boolean {
  const startAMs = Date.parse(startA);
  const endAMs = endA === null ? Number.POSITIVE_INFINITY : Date.parse(endA);
  const startBMs = Date.parse(startB);
  const endBMs = endB === null ? Number.POSITIVE_INFINITY : Date.parse(endB);
  return startAMs < endBMs && startBMs < endAMs;
}
