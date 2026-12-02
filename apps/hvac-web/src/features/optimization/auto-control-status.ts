import type {
  ArmAutoControlLeaseRequest,
  AutoControlLease,
  AutoControlLeaseStatus,
  ExecutionMonitorStatus,
  OptimizationExecutionMonitor,
} from '../../api/generated/platformGateway.gen.ts';

export type AutoControlExecutionMode = 'CLOSED_LOOP' | 'SHADOW';

export const AUTO_CONTROL_EXECUTION_MODES = ['CLOSED_LOOP', 'SHADOW'] as const;

export type AutoControlLeaseWithExecutionMode = AutoControlLease & {
  readonly executionMode?: AutoControlExecutionMode;
};

export type ArmAutoControlLeaseRequestWithExecutionMode = ArmAutoControlLeaseRequest & {
  readonly executionMode?: AutoControlExecutionMode;
};

export const EXECUTION_MODE_PRESENTATION: Readonly<Record<
  AutoControlExecutionMode,
  {
    readonly optionTitle: string;
    readonly optionDescription: string;
    readonly tileLabel: string;
    readonly monitorBadge: string;
  }
>> = {
  CLOSED_LOOP: {
    optionTitle: '自动执行',
    optionDescription: '按护栏校验通过后直接向网关下发控制设定点，并持续 30 分钟巡检与异常回退。',
    tileLabel: '自动下发',
    monitorBadge: '自动执行',
  },
  SHADOW: {
    optionTitle: '只记录模式（只记录不下发）',
    optionDescription: '完整执行实时遥测与物理护栏计算并留痕对比，在最后一跳拦截，绝不下发设备指令。',
    tileLabel: '只记录模式',
    monitorBadge: '只记录',
  },
};

export function resolveAutoControlExecutionMode(
  source: { readonly executionMode?: AutoControlExecutionMode } | null | undefined,
): AutoControlExecutionMode {
  return source?.executionMode === 'SHADOW' ? 'SHADOW' : 'CLOSED_LOOP';
}

export function formatAutoControlExecutionMode(mode: AutoControlExecutionMode): string {
  return EXECUTION_MODE_PRESENTATION[mode].tileLabel;
}

export function resolveMonitorExecutionMode(
  monitor: Pick<OptimizationExecutionMonitor, 'status'> & { readonly executionMode?: AutoControlExecutionMode },
): AutoControlExecutionMode {
  if (monitor.executionMode === 'SHADOW' || monitor.status === 'SHADOW_RECORDED') {
    return 'SHADOW';
  }
  return 'CLOSED_LOOP';
}

export type MonitorTargetUnit = 'C' | 'Hz' | '%';

const MONITOR_LOOP_LABELS: Readonly<Record<string, string>> = {
  PLANT: '冷冻水供水',
  CHW_PUMP: '冷冻泵变频',
  CW_PUMP: '冷却泵变频',
  CT_FAN: '冷却塔风机',
};

export function resolveMonitorUnit(
  monitor: Pick<OptimizationExecutionMonitor, 'targetCapability' | 'targetUnit'>,
): MonitorTargetUnit {
  if (monitor.targetUnit === 'Hz' || monitor.targetUnit === '%' || monitor.targetUnit === 'C') {
    return monitor.targetUnit;
  }
  if (monitor.targetCapability === 'SET_FREQUENCY') return 'Hz';
  if (monitor.targetCapability === 'SET_FAN_SPEED') return '%';
  return 'C';
}

export function formatMonitorLoopLabel(
  loopKey: string | null | undefined,
  targetCapability?: string | null,
): string {
  const normalized = loopKey?.trim().toUpperCase() ?? '';
  if (normalized && MONITOR_LOOP_LABELS[normalized]) {
    return MONITOR_LOOP_LABELS[normalized];
  }
  if (targetCapability === 'SET_FREQUENCY') return '水泵变频';
  if (targetCapability === 'SET_FAN_SPEED') return '冷却塔风机';
  return '冷冻水供水';
}

export function formatMonitorNumericValue(
  value: number | undefined,
  unit: MonitorTargetUnit,
  digits = 1,
): string {
  if (value === undefined || !Number.isFinite(value)) return '暂无';
  const formatted = value.toFixed(digits);
  if (unit === '%') return `${formatted}%`;
  if (unit === 'Hz') return `${formatted} Hz`;
  return `${formatted} °C`;
}

export function formatMonitorExecutionMode(mode: AutoControlExecutionMode): string {
  return EXECUTION_MODE_PRESENTATION[mode].monitorBadge;
}

export interface MonitorDecisionTracePresentation {
  readonly label: string;
  readonly title: string;
}

export function formatMonitorDecisionTrace(
  monitor: { readonly decisionId?: string | null; readonly traceId?: string },
): MonitorDecisionTracePresentation | null {
  const decisionId = monitor.decisionId?.trim() ?? '';
  const traceId = monitor.traceId?.trim() ?? '';
  if (!decisionId && !traceId) return null;
  const parts: string[] = [];
  if (decisionId) parts.push(`决策编号：${decisionId}`);
  if (traceId) parts.push(`追踪编号：${traceId}`);
  return {
    label: '已记录决策轨迹',
    title: parts.join(' · '),
  };
}

export const AUTO_CONTROL_CAPABILITY_LABELS: Readonly<Record<string, string>> = {
  SET_CHILLED_WATER_TEMPERATURE_SETPOINT: '调整冷冻水供水温度设定',
  SET_TEMPERATURE_SETPOINT: '调整温度设定',
  SET_FREQUENCY: '调整运行频率',
  SET_FAN_SPEED: '调整风机转速',
  SET_LOAD_LIMIT: '调整负荷上限',
  SET_OPENING: '调整阀门开度',
  START: '启动设备',
  STOP: '停止设备',
  START_UNIT_SEQUENCE: '一键启动机组',
  STOP_UNIT_SEQUENCE: '一键停机',
  RESET_FAULT: '复位故障',
};

export const SELECTABLE_LEASE_CAPABILITIES = [
  'SET_CHILLED_WATER_TEMPERATURE_SETPOINT',
  'SET_TEMPERATURE_SETPOINT',
  'SET_FREQUENCY',
  'SET_FAN_SPEED',
  'SET_LOAD_LIMIT',
  'SET_OPENING',
] as const;

export function formatAutoControlCapability(capability: string): string {
  return AUTO_CONTROL_CAPABILITY_LABELS[capability] ?? '受控设备调节';
}

export const LEASE_STATUS_PRESENTATION: Readonly<Record<
  AutoControlLeaseStatus,
  { readonly label: string; readonly tone: 'success' | 'destructive' | 'neutral' }
>> = {
  ACTIVE: { label: '自动控制生效中', tone: 'success' },
  TRIPPED: { label: '已触发保护退出', tone: 'destructive' },
  REVOKED: { label: '已人工撤回', tone: 'neutral' },
  EXPIRED: { label: '已到期', tone: 'neutral' },
};

export const MONITOR_STATUS_PRESENTATION: Readonly<Record<
  ExecutionMonitorStatus,
  { readonly label: string; readonly tone: 'in-progress' | 'success' | 'warning' | 'destructive' }
>> = {
  PENDING_SUBMIT: { label: '待下发', tone: 'in-progress' },
  OBSERVING: { label: '观察中', tone: 'in-progress' },
  VERIFIED: { label: '已核验通过', tone: 'success' },
  ROLLED_BACK: { label: '已自动回退', tone: 'warning' },
  TRIPPED: { label: '已触发保护退出', tone: 'destructive' },
  TRIPPED_ROLLED_BACK: { label: '已自动回退', tone: 'warning' },
  ROLLBACK_FAILED: { label: '回退失败退出', tone: 'destructive' },
  SHADOW_RECORDED: { label: '只记录模式的记录', tone: 'in-progress' },
  SUBMIT_FAILED: { label: '下发失败', tone: 'destructive' },
  MANUAL_OVERRIDE: { label: '人工接管退出', tone: 'warning' },
};

function formatUnitsInMetrics(raw: string): string {
  return raw
    .replace(/(-?\d+(?:\.\d+)?)C\b/g, '$1 °C')
    .replace(/(-?\d+(?:\.\d+)?)Hz\b/g, '$1 Hz')
    .replace(/(-?\d+(?:\.\d+)?)kW\b/g, '$1 kW')
    .replace(/\*/g, ' × ')
    .replace(/\s+/g, ' ')
    .trim();
}

const EXACT_TRIP_REASONS: Readonly<Record<string, string>> = {
  telemetry_unhealthy_over_5m: '关键遥测连续异常超过 5 分钟，已触发保护退出',
  'superseded by new operator lease': '已被操作员重新开启的新授权替换',
  supply_temperature_below_min: '供水温度低于防冻下限，已触发保护退回',
  stale_or_bad_telemetry: '实时传感器数据过期或质量异常，已暂停自动调节',
  device_fault_or_local_manual: '设备存在故障报警或处于现场就地手动，自动调节已锁定',
  cabinet_local_manual: '设备存在故障报警或处于现场就地手动，自动调节已锁定',
  manual_override_backoff: '检测到人工干预设定值，AI 自动调节已进入退避保护窗口',
  cabinet_setpoint_manual_override: '检测到人工干预设定值，AI 自动调节已进入退避保护窗口',
  within_deadband: '目标差值在调节死区内，跳过下发以保护设备动作寿命',
  setpoint_tracking_deviation: '设定值超时未收敛，已自动回退并退出自动控制',
};

const GUARDRAIL_VERDICT_LABELS: Readonly<Record<string, string>> = {
  allowed: '护栏校验通过',
  pass: '护栏校验通过',
  passed: '护栏校验通过',
  ok: '护栏校验通过',
  clamped: '已按安全边界限幅',
  clamped_to_bounds: '已按安全边界限幅',
  clamped_to_step: '已按单次最大步长限幅',
  step_clamped: '已按单次最大步长限幅',
  bound_clamped: '已按安全边界限幅',
  deadband_skip: '处于调节死区内，已跳过下发',
  within_deadband: '处于调节死区内，已跳过下发',
  skipped_deadband: '处于调节死区内，已跳过下发',
  vetoed: '已由安全护栏拦截',
  manual_override_backoff: '处于人工干预退避窗口',
  cabinet_setpoint_manual_override: '处于人工干预退避窗口',
  supply_temperature_below_min: '低于防冻下限保护阈值',
  stale_or_bad_telemetry: '传感器数据过期或质量异常',
  device_fault_or_local_manual: '设备故障或就地手动锁定',
  cabinet_local_manual: '设备故障或就地手动锁定',
  blocked: '已由安全护栏拦截',
  rejected: '已由安全护栏拦截',
  denied: '已由安全护栏拦截',
};

/**
 * Translates backend auto-control trip codes and monitor reasons into operator Chinese
 * without leaking raw snake_case identifiers.
 */
export function formatAutoControlTripReason(reason: string | null | undefined): string {
  const trimmed = reason?.trim() ?? '';
  if (!trimmed) return '暂无';
  const normalized = trimmed.toLowerCase();
  const exact = EXACT_TRIP_REASONS[normalized];
  if (exact) return exact;

  const parenMatch = /^([a-z0-9_]+)\s*\(([^)]+)\)$/.exec(normalized);
  if (parenMatch) {
    const mapped = EXACT_TRIP_REASONS[parenMatch[1]];
    if (mapped) {
      const rawParenMatch = /^[a-zA-Z0-9_]+\s*\(([^)]+)\)$/.exec(trimmed);
      const detail = rawParenMatch ? formatUnitsInMetrics(rawParenMatch[1]) : formatUnitsInMetrics(parenMatch[2]);
      return `${mapped}（${detail}）`;
    }
  }

  for (const [code, message] of Object.entries(EXACT_TRIP_REASONS)) {
    if (normalized.startsWith(`${code} `) || normalized.startsWith(`${code}:`)) {
      return message;
    }
  }

  const supplyMatch = /^supply_temperature_exceeded_max\s*\(([^)]+)\)$/.exec(trimmed);
  if (supplyMatch) {
    return `冷冻水供水温度超出上限（${formatUnitsInMetrics(supplyMatch[1])}）`;
  }
  if (trimmed.startsWith('supply_temperature_exceeded_max')) {
    return '冷冻水供水温度超出授权上限';
  }
  const zoneMatch = /^zone_temperature_exceeded_max\s+\S+\s*\(([^)]+)\)$/.exec(trimmed);
  if (zoneMatch) {
    return `室内温度超出上限（${formatUnitsInMetrics(zoneMatch[1])}）`;
  }
  if (trimmed.startsWith('zone_temperature_exceeded_max')) {
    return '室内温度超出授权上限';
  }
  const powerMatch = /^chiller_power_exceeded_90pct\s+\S+\s*\(([^)]+)\)$/.exec(trimmed);
  if (powerMatch) {
    return `冷机运行功率超过额定 90%（${formatUnitsInMetrics(powerMatch[1])}）`;
  }
  if (trimmed.startsWith('chiller_power_exceeded_90pct')) {
    return '冷机运行功率超过额定 90%';
  }
  if (/\p{Script=Han}/u.test(trimmed)) {
    return trimmed;
  }
  return '触发安全边界保护退出';
}

/**
 * Translates backend guardrail verdicts into plain Chinese without leaking internal enums.
 */
export function formatGuardrailVerdict(verdict: string | null | undefined): string | null {
  const trimmed = verdict?.trim() ?? '';
  if (!trimmed) return null;
  const mapped = GUARDRAIL_VERDICT_LABELS[trimmed.toLowerCase()];
  if (mapped) return mapped;
  if (/\p{Script=Han}/u.test(trimmed)) {
    return trimmed;
  }
  return '已触发安全护栏校核';
}

export interface ActiveLeaseBackoffNotice {
  readonly until: string | null;
  readonly reasonText: string | null;
}

/**
 * Determines whether an active lease is currently paused under manual override backoff.
 * A valid `manualBackoffUntil` in the past supersedes a stale reason string.
 */
export function resolveActiveLeaseBackoff(
  lease: { readonly manualBackoffUntil?: string | null; readonly manualBackoffReason?: string } | null | undefined,
  nowMs: number = Date.now(),
): ActiveLeaseBackoffNotice | null {
  if (!lease) return null;
  const rawUntil = lease.manualBackoffUntil?.trim() ?? '';
  const untilMs = rawUntil ? Date.parse(rawUntil) : Number.NaN;
  const hasValidUntil = Number.isFinite(untilMs);
  if (hasValidUntil && untilMs <= nowMs) {
    return null;
  }
  const hasFutureUntil = hasValidUntil && untilMs > nowMs;
  const rawReason = lease.manualBackoffReason?.trim() ?? '';
  if (!hasFutureUntil && !rawReason) {
    return null;
  }
  return {
    until: hasFutureUntil ? rawUntil : null,
    reasonText: rawReason ? formatAutoControlTripReason(rawReason) : null,
  };
}

export type ExecutionMonitorFilter = 'all' | 'active' | 'tripped' | 'shadow';

const TRIPPED_MONITOR_STATUSES = new Set<ExecutionMonitorStatus>([
  'TRIPPED',
  'TRIPPED_ROLLED_BACK',
  'ROLLED_BACK',
  'ROLLBACK_FAILED',
  'SUBMIT_FAILED',
  'MANUAL_OVERRIDE',
]);

export function filterExecutionMonitors(
  items: readonly OptimizationExecutionMonitor[],
  filter: ExecutionMonitorFilter,
): OptimizationExecutionMonitor[] {
  if (filter === 'all') return [...items];
  if (filter === 'active') {
    return items.filter((item) => item.status === 'OBSERVING' || item.status === 'PENDING_SUBMIT');
  }
  if (filter === 'tripped') {
    return items.filter((item) => TRIPPED_MONITOR_STATUSES.has(item.status));
  }
  return items.filter((item) => resolveMonitorExecutionMode(item) === 'SHADOW');
}
