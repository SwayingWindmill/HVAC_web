// Site-wide equipment control target indexing and adaptive (1-to-100 devices) presentation model
// for the 运行 -> 控制 view, driving both solo cards (N <= 6) and collapsible accordions (N > 6).

import type { RawSiteAssetModel, RawSpaceRecord, RawTelemetryPointRecord } from './asset-model-cache';
import {
  ACTION_ORDER,
  clampAndRoundSetting,
  evaluateInterlockReason,
  formatSettingValue,
  HIGH_RISK_ACTIONS,
  isActionCapability,
  isActionRelevantForRunState,
  isControlRelationshipActive,
  isRelationshipValidAt,
  isSettingCapability,
  MAINTENANCE_ALLOWED_ACTIONS,
  metadataNumber,
  metadataRecord,
  parseInterlocks,
  type ActionCapability,
  type ActiveMaintenanceWindow,
  type CommandRecord,
  type DeviceControlAction,
  type DeviceControlSetting,
  type DeviceControlTarget,
  type InterlockRule,
  type SiteControlMode,
  type SiteControlState,
} from './control';
import type { Plant, PlantDevice, PlantReading } from './plant';
import { cleanBranchCode, inferHydraulicAssetIndex } from '../shared/plantTopology';
import { formatTelemetryDisplayValue, formatTelemetryUnit } from '../shared/centralPlantTelemetry';

export type ControlLayoutMode = 'solo' | 'grouped';
export type SiteControlStatusFilter = 'all' | 'running' | 'stopped' | 'attention';
export type SiteControlGroupBy = 'unit' | 'space' | 'type';

export interface SiteControlTarget extends DeviceControlTarget {
  readonly telemetryDeviceIds: readonly string[];
  readonly primaryDeviceName: string;
  readonly assetCode: string;
  readonly branchCode: string | null;
  readonly spaceId: string | null;
  readonly spaceLabel: string;
  readonly assetTypeLabel: string;
}

export interface AuthorityBarView {
  readonly mode: SiteControlMode;
  readonly dotTone: 'running' | 'warning' | 'bad';
  readonly label: string;
  readonly leaseHint: string;
  readonly canSwitchMode: boolean;
  readonly maintenanceNote: string;
}

export interface SiteControlPrimaryAction {
  readonly label: string;
  readonly kind: 'stop' | 'start' | 'reset' | 'disabled' | 'busy';
  readonly pointId: string;
  readonly capability: ActionCapability | null;
  readonly disabled: boolean;
  readonly disabledReason: string;
}

export interface SiteControlSettingSummary {
  readonly pointId: string;
  readonly assetId: string;
  readonly label: string;
  readonly text: string;
  readonly unit: string | null;
  readonly minimum: number;
  readonly maximum: number;
  readonly step: number;
  readonly currentNumeric: number | null;
  readonly currentText: string;
  readonly draftValue: number;
  readonly draftText: string;
  readonly disabled: boolean;
  readonly disabledReason: string;
}

export interface SiteControlRowView {
  readonly assetId: string;
  readonly primaryDeviceId: string;
  readonly name: string;
  readonly assetTypeLabel: string;
  readonly spaceLabel: string;
  readonly dotTone: 'running' | 'stopped' | 'fault' | 'locked' | 'offline';
  readonly subtitle: string;
  readonly hint: string;
  readonly inlineSetting: SiteControlSettingSummary | null;
  readonly primaryAction: SiteControlPrimaryAction;
  /** 一键启停 for an asset that starts and stops as a sequence (a 机组): start when idle, stop when running. */
  readonly sequenceAction: SiteControlGroupAction | null;
}

export interface SiteControlSoloCardView extends SiteControlRowView {
  readonly secondaryAction: SiteControlPrimaryAction | null;
  readonly settings: readonly SiteControlSettingSummary[];
}

export interface SiteControlGroupAction {
  readonly label: string;
  readonly kind: 'stop' | 'start' | 'disabled';
  readonly assetId: string;
  readonly pointId: string;
  readonly capability: 'START_UNIT_SEQUENCE' | 'STOP_UNIT_SEQUENCE';
  readonly disabled: boolean;
  readonly disabledReason: string;
}

export interface SiteControlGroupView {
  readonly groupId: string;
  readonly title: string;
  readonly dotTone: 'running' | 'stopped' | 'fault' | 'locked';
  readonly summary: string;
  readonly totalCount: number;
  readonly expanded: boolean;
  readonly unitAction: SiteControlGroupAction | null;
  readonly rows: readonly SiteControlRowView[];
  readonly remainingCount: number;
}

export interface SiteControlViewModel {
  readonly totalTargets: number;
  readonly layoutMode: ControlLayoutMode;
  readonly authorityBar: AuthorityBarView;
  readonly soloCards: readonly SiteControlSoloCardView[];
  readonly groupBy: SiteControlGroupBy;
  readonly availableGroupBys: readonly { readonly key: SiteControlGroupBy; readonly label: string }[];
  readonly statusFilters: readonly { readonly key: SiteControlStatusFilter; readonly label: string; readonly count: number }[];
  readonly activeFilter: SiteControlStatusFilter;
  readonly query: string;
  readonly groups: readonly SiteControlGroupView[];
  readonly emptyMessage: string;
}

const GROUP_PAGE_SIZE = 8;
export const SOLO_CONTROL_THRESHOLD = 6;

const ASSET_TYPE_LABELS: Readonly<Record<string, string>> = {
  CHILLER: '冷水机组',
  CHILLED_WATER_PUMP: '冷冻水泵',
  COOLING_WATER_PUMP: '冷却水泵',
  COOLING_TOWER: '冷却塔',
  AHU: '空调箱',
  HEAT_PUMP: '热泵机组',
  VRF: '多联机',
  FAN_COIL: '风机盘管',
  EXHAUST_FAN: '排风机',
  MOTORIZED_VALVE: '电动阀',
  ISOLATION_VALVE: '隔离阀',
  OTHER: '其他设备',
};

const ASSET_TYPE_ORDER: readonly string[] = [
  'CHILLER',
  'CHILLED_WATER_PUMP',
  'COOLING_WATER_PUMP',
  'COOLING_TOWER',
  'HEAT_PUMP',
  'AHU',
  'VRF',
  'FAN_COIL',
  'EXHAUST_FAN',
  'MOTORIZED_VALVE',
  'ISOLATION_VALVE',
];

const OPEN_COMMAND_STATUSES = new Set([
  'SUBMITTED',
  'VALIDATING',
  'AWAITING_APPROVAL',
  'APPROVED',
  'QUEUED',
  'DISPATCHING',
  'OUTCOME_UNKNOWN',
]);

function assetTypeLabel(assetType: string): string {
  return ASSET_TYPE_LABELS[assetType] ?? '可控设备';
}

function resolveSpaceLabel(spaceId: string | null, spacesById: ReadonlyMap<string, RawSpaceRecord>): string {
  if (!spaceId) return '';
  const chain: string[] = [];
  const visited = new Set<string>();
  let cursor: RawSpaceRecord | undefined = spacesById.get(spaceId);
  while (cursor && !visited.has(cursor.id) && chain.length < 3) {
    visited.add(cursor.id);
    if (cursor.displayName) chain.unshift(cursor.displayName);
    cursor = cursor.parentSpaceId ? spacesById.get(cursor.parentSpaceId) : undefined;
  }
  return chain.join(' · ');
}

/**
 * Single-pass O(P + R) extraction of all controllable site assets keyed strictly by assetId
 * (never deviceId), so multi-device assets deduplicate and 1-PLC-to-N-valves assets stay distinct.
 */
export function parseSiteControlTargets(
  model: RawSiteAssetModel,
  at: Date = new Date(),
): readonly SiteControlTarget[] {
  const assetsById = new Map(model.assets.map((asset) => [asset.id, asset]));
  const deviceById = new Map(model.devices.map((device) => [device.id, device]));
  const deviceCodeById = new Map(model.devices.map((device) => [device.id, device.code ?? device.displayName]));
  const spacesById = new Map((model.spaces ?? []).map((space) => [space.id, space]));

  const pointsById = new Map<string, RawTelemetryPointRecord>();
  const feedbackByDeviceAndCode = new Map<string, RawTelemetryPointRecord>();
  for (const point of model.telemetryPoints) {
    if (point.status !== 'ACTIVE') continue;
    pointsById.set(point.id, point);
    if (point.pointType !== 'COMMAND') {
      feedbackByDeviceAndCode.set(`${point.reportingDeviceId}:${point.pointCode}`, point);
    }
  }

  const boundDevicesByAsset = new Map<string, Set<string>>();
  const spaceByEntityKey = new Map<string, string>();
  const validRelationships = model.relationships.filter((rel) => isRelationshipValidAt(rel, at));
  const hydraulicByAsset = inferHydraulicAssetIndex(model.assets, validRelationships);

  for (const rel of validRelationships) {
    if (rel.fromType === 'DEVICE' && rel.toType === 'ASSET') {
      const device = deviceById.get(rel.fromId);
      if (device && device.deviceType !== 'GATEWAY') {
        const set = boundDevicesByAsset.get(rel.toId) ?? new Set<string>();
        set.add(rel.fromId);
        boundDevicesByAsset.set(rel.toId, set);
      }
    } else if (rel.toType === 'SPACE' && (rel.fromType === 'ASSET' || rel.fromType === 'DEVICE')) {
      const key = `${rel.fromType}:${rel.fromId}`;
      if (!spaceByEntityKey.has(key)) spaceByEntityKey.set(key, rel.toId);
    }
  }

  const grouped = new Map<string, {
    controllerDeviceId: string;
    actions: DeviceControlAction[];
    settings: DeviceControlSetting[];
  }>();

  for (const rel of validRelationships) {
    if (!isControlRelationshipActive(rel, at)) continue;
    const point = pointsById.get(rel.fromId);
    if (!point || point.pointType !== 'COMMAND' || point.writable !== true) continue;
    const asset = assetsById.get(rel.toId);
    if (!asset || (asset.status !== undefined && asset.status !== 'ACTIVE')) continue;

    const meta = metadataRecord(point);
    if (meta.actuationMode === 'EMERGENCY_DO_RELEASE') continue;
    const capability = typeof meta.capability === 'string' ? meta.capability : '';
    const bucket = grouped.get(asset.id) ?? {
      controllerDeviceId: point.reportingDeviceId,
      actions: [],
      settings: [],
    };
    grouped.set(asset.id, bucket);

    if (isActionCapability(capability)) {
      const interlocks: InterlockRule[] = parseInterlocks(meta, deviceCodeById);
      bucket.actions.push({
        assetId: asset.id,
        pointId: point.id,
        capability,
        label: point.displayName,
        highRisk: HIGH_RISK_ACTIONS.has(capability),
        requiresCode: false,
        interlocks,
      });
      continue;
    }

    if (!isSettingCapability(capability)) continue;
    const minimum = metadataNumber(meta, 'minimum');
    const maximum = metadataNumber(meta, 'maximum');
    const parameterKey = meta.parameterKey;
    if (minimum === null || maximum === null || minimum > maximum || typeof parameterKey !== 'string' || parameterKey.length === 0) {
      continue;
    }
    const rawStep = metadataNumber(meta, 'step');
    const step = rawStep !== null && rawStep > 0 ? rawStep : 1;
    const feedbackCode = typeof meta.feedbackPointKey === 'string' ? meta.feedbackPointKey : null;
    const boundDevices = boundDevicesByAsset.get(asset.id);
    let feedback: RawTelemetryPointRecord | undefined;
    if (feedbackCode !== null) {
      feedback = feedbackByDeviceAndCode.get(`${point.reportingDeviceId}:${feedbackCode}`);
      if (!feedback && boundDevices) {
        for (const devId of boundDevices) {
          feedback = feedbackByDeviceAndCode.get(`${devId}:${feedbackCode}`);
          if (feedback) break;
        }
      }
    }

    bucket.settings.push({
      assetId: asset.id,
      pointId: point.id,
      capability,
      label: point.displayName,
      parameterKey,
      unit: formatTelemetryUnit(point.unit),
      minimum,
      maximum,
      step,
      feedbackSourceKey: feedback?.sourceKey ?? null,
    });
  }

  return [...grouped.entries()]
    .filter(([, bucket]) => bucket.actions.length > 0 || bucket.settings.length > 0)
    .map(([assetId, bucket]) => {
      const asset = assetsById.get(assetId)!;
      const boundSet = new Set(boundDevicesByAsset.get(assetId) ?? []);
      boundSet.add(bucket.controllerDeviceId);
      const telemetryDeviceIds = [...boundSet];
      const hydraulic = hydraulicByAsset.get(assetId);
      const branchCode = cleanBranchCode(asset.branchCode) ?? hydraulic?.branchCode ?? null;
      let spaceId = spaceByEntityKey.get(`ASSET:${assetId}`) ?? null;
      if (!spaceId) {
        for (const devId of telemetryDeviceIds) {
          const candidate = spaceByEntityKey.get(`DEVICE:${devId}`);
          if (candidate) {
            spaceId = candidate;
            break;
          }
        }
      }
      const controllerDevice = deviceById.get(bucket.controllerDeviceId);
      return {
        assetId,
        assetName: asset.displayName,
        assetType: asset.assetType,
        assetTypeLabel: assetTypeLabel(asset.assetType),
        assetCode: asset.code ?? asset.displayName,
        deviceId: bucket.controllerDeviceId,
        primaryDeviceName: controllerDevice?.displayName ?? asset.displayName,
        telemetryDeviceIds,
        branchCode,
        spaceId,
        spaceLabel: resolveSpaceLabel(spaceId, spacesById),
        actions: [...bucket.actions].sort(
          (left, right) => ACTION_ORDER.indexOf(left.capability) - ACTION_ORDER.indexOf(right.capability),
        ),
        settings: bucket.settings,
      };
    })
    .sort((left, right) => {
      const typeDelta = assetTypeRank(left.assetType) - assetTypeRank(right.assetType);
      return typeDelta !== 0 ? typeDelta : left.assetName.localeCompare(right.assetName, 'zh-CN');
    });
}

function assetTypeRank(assetType: string): number {
  const index = ASSET_TYPE_ORDER.indexOf(assetType);
  return index === -1 ? ASSET_TYPE_ORDER.length : index;
}

function resolvePlantDeviceForTarget(
  target: SiteControlTarget,
  plant: Plant,
  deviceById: ReadonlyMap<string, PlantDevice>,
): PlantDevice | undefined {
  const unitMatch = plant.units.find((unit) => unit.unitId === target.assetId);
  if (unitMatch) return unitMatch;
  const controller = deviceById.get(target.deviceId);
  if (controller) return controller;
  for (const devId of target.telemetryDeviceIds) {
    const candidate = deviceById.get(devId);
    if (candidate) return candidate;
  }
  return undefined;
}

function formatLeaseClockShort(iso: string, timezone = 'Asia/Shanghai'): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '--:--';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(ms));
    const hour = parts.find((part) => part.type === 'hour')?.value;
    const minute = parts.find((part) => part.type === 'minute')?.value;
    if (hour && minute) return `${hour}:${minute}`;
  } catch {
    // Fallback UTC+8 clock on runtimes lacking ICU timezone data.
  }
  const local = new Date(ms + 8 * 3_600_000);
  return `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}`;
}

function buildAuthorityBar(options: {
  readonly controlState: SiteControlState | null;
  readonly activeLease: {
    readonly status: string;
    readonly expiresAt: string;
    readonly manualBackoffUntil?: string | null;
    readonly executionMode?: string;
  } | null | undefined;
  readonly canSwitchMode: boolean;
  readonly nowMs: number;
  readonly timezone?: string;
}): AuthorityBarView {
  const { controlState, activeLease, canSwitchMode, nowMs, timezone } = options;
  const mode: SiteControlMode = controlState?.controlMode ?? 'REMOTE_AUTO';

  let leaseHint = '';
  if (mode === 'REMOTE_AUTO' && activeLease && activeLease.status === 'ACTIVE') {
    const expMs = Date.parse(activeLease.expiresAt);
    if (Number.isFinite(expMs) && expMs > nowMs) {
      const backoffMs = activeLease.manualBackoffUntil ? Date.parse(activeLease.manualBackoffUntil) : Number.NaN;
      if (Number.isFinite(backoffMs) && backoffMs > nowMs) {
        leaseHint = 'AI 退避中';
      } else if (activeLease.executionMode === 'SHADOW') {
        leaseHint = '影子跟跑';
      } else {
        leaseHint = `AI 托管至 ${formatLeaseClockShort(activeLease.expiresAt, timezone)}`;
      }
    }
  }

  const maintenanceNote = controlState?.activeMaintenanceWindow
    ? `检修窗口「${controlState.activeMaintenanceWindow.title}」期间仅允许停机与复位`
    : '';

  if (controlState === null) {
    return {
      mode,
      dotTone: 'warning',
      label: '控制状态未同步',
      leaseHint: '',
      canSwitchMode: false,
      maintenanceNote: '',
    };
  }
  if (mode === 'MANUAL_OVERRIDE') {
    return {
      mode,
      dotTone: 'warning',
      label: '人工接管',
      leaseHint: controlState.reason || '平台暂停远程下发',
      canSwitchMode,
      maintenanceNote,
    };
  }
  if (mode === 'SAFE_SHUTDOWN_EXIT') {
    return {
      mode,
      dotTone: 'bad',
      label: '安全退出',
      leaseHint: controlState.reason || '已交回现场控制柜',
      canSwitchMode,
      maintenanceNote,
    };
  }
  return {
    mode,
    dotTone: 'running',
    label: '远程自动',
    leaseHint,
    canSwitchMode,
    maintenanceNote,
  };
}

function readingMetricText(reading: PlantReading | null, shortLabel: string): string {
  if (!reading || reading.display === '—') return '';
  const unit = reading.unit ? ` ${reading.unit}` : '';
  return `${shortLabel} ${reading.display}${unit}`.trim();
}

function compactSpaceLabel(spaceLabel: string): string {
  if (!spaceLabel) return '';
  const parts = spaceLabel.split(' · ');
  return parts[parts.length - 1] ?? spaceLabel;
}

function buildLeadSubtitle(target: SiteControlTarget, device: PlantDevice | undefined, blockedReason: string): string {
  if (blockedReason) return blockedReason;
  if (!device) return '暂未绑定采集状态';
  if (device.connection === 'OFFLINE') return '设备离线 · 检查供电与通信';
  if (device.connection === 'SLEEPING') return '设备休眠中';

  const parts: string[] = [];
  const prefix = target.assetType === 'CHILLER' ? 'chiller'
    : target.assetType === 'CHILLED_WATER_PUMP' ? 'chwp'
      : target.assetType === 'COOLING_WATER_PUMP' ? 'cwp'
        : target.assetType === 'COOLING_TOWER' ? 'cooling_tower'
          : '';
  const candidateKeys: readonly { readonly key: string; readonly label: string }[] = prefix
    ? [
      { key: `${prefix}.leaving_chilled_water_temperature`, label: '出水' },
      { key: `${prefix}.frequency`, label: '' },
      { key: `${prefix}.fan_speed`, label: '风速' },
      { key: `${prefix}.active_power`, label: '' },
      { key: `${prefix}.power`, label: '' },
      { key: `${prefix}.compressor_load`, label: '负载' },
    ]
    : [
      { key: 'ahu.supply_air_temperature', label: '送风' },
      { key: 'zone.temperature', label: '室温' },
      { key: 'valve.opening', label: '开度' },
    ];

  for (const item of candidateKeys) {
    const formatted = readingMetricText(device.reading(item.key), item.label);
    if (formatted) parts.push(formatted);
    if (parts.length >= 2) break;
  }

  if (parts.length > 0) return parts.join(' · ');
  if (device.runState === 'FAULT') return device.faultCode ? `故障代码 ${device.faultCode}` : '设备故障报警';
  if (device.runState === 'RUNNING') return '运行中';
  if (device.runState === 'STOPPED') return '待机就绪';
  return '在线 · 无运行态读数';
}

function hasBlockingGuard(
  target: SiteControlTarget,
  device: PlantDevice | undefined,
  controlState: SiteControlState | null,
  nowMs: number,
): { readonly blocked: boolean; readonly locked: boolean; readonly text: string } {
  if (controlState === null) {
    return { blocked: true, locked: false, text: '控制状态未同步，暂不下发' };
  }
  if (controlState.controlMode === 'MANUAL_OVERRIDE') {
    return { blocked: true, locked: false, text: '人工接管中，禁止远程控制' };
  }
  if (controlState.controlMode === 'SAFE_SHUTDOWN_EXIT') {
    return { blocked: true, locked: false, text: '站点已安全退出，仅可本地操作' };
  }
  const lock = controlState.assetLocks.find((item) => item.assetId === target.assetId && item.lockMode !== 'UNLOCKED');
  if (lock) {
    const modeLabel = lock.lockMode === 'MAINTENANCE_LOCK' ? '维保挂牌' : '手动锁定';
    const by = lock.updatedByName ? `${lock.updatedByName} 锁定` : modeLabel;
    return { blocked: true, locked: true, text: lock.reason ? `${by} · ${lock.reason}` : by };
  }
  const safetyLock = (controlState.devicePriorityLocks ?? []).find((item) => {
    if (!target.telemetryDeviceIds.includes(item.deviceId) || item.lockedPriority !== 'SAFETY_INTERLOCK') return false;
    const until = Date.parse(item.lockedUntil);
    return Number.isFinite(until) && until > nowMs;
  });
  if (safetyLock) {
    return { blocked: true, locked: true, text: safetyLock.reason || '安全联锁保护锁定中' };
  }
  if (!device || device.connection === 'OFFLINE') {
    return { blocked: true, locked: false, text: '设备离线' };
  }
  if (device.connection === 'SLEEPING') {
    return { blocked: true, locked: false, text: '设备休眠中' };
  }
  if (device.connection !== 'ONLINE') {
    return { blocked: true, locked: false, text: '在线状态未确认' };
  }
  return { blocked: false, locked: false, text: '' };
}

function choosePrimaryCapability(
  actions: readonly DeviceControlAction[],
  device: PlantDevice | undefined,
): DeviceControlAction | null {
  const byCap = new Map(actions.map((item) => [item.capability, item]));
  const singleActions = actions.filter(
    (item) => item.capability !== 'START_UNIT_SEQUENCE' && item.capability !== 'STOP_UNIT_SEQUENCE',
  );
  if (singleActions.length === 0) return null;

  if (device?.runState === 'FAULT') {
    return byCap.get('RESET_FAULT') ?? byCap.get('STOP') ?? singleActions[0];
  }
  if (device?.runState === 'RUNNING') {
    return byCap.get('STOP') ?? singleActions[0];
  }
  if (device?.runState === 'STOPPED') {
    return byCap.get('START') ?? singleActions[0];
  }
  return byCap.get('STOP') ?? byCap.get('START') ?? byCap.get('RESET_FAULT') ?? singleActions[0];
}

function buildActionButton(options: {
  readonly action: DeviceControlAction | null;
  readonly target: SiteControlTarget;
  readonly device: PlantDevice | undefined;
  readonly guardInfo: { readonly blocked: boolean; readonly locked: boolean; readonly text: string };
  readonly controlState: SiteControlState | null;
  readonly activeMaintenanceWindow: ActiveMaintenanceWindow | null | undefined;
  readonly openCmd: CommandRecord | undefined;
  readonly canExecuteHighRisk: boolean;
  readonly runStateByDeviceId: ReadonlyMap<string, string>;
  readonly nameByDeviceId: ReadonlyMap<string, string>;
}): SiteControlPrimaryAction {
  const {
    action,
    device,
    guardInfo,
    activeMaintenanceWindow,
    openCmd,
    canExecuteHighRisk,
    runStateByDeviceId,
    nameByDeviceId,
  } = options;

  if (openCmd) {
    return {
      label: openCmd.status === 'AWAITING_APPROVAL' ? '待审批' : '下发中…',
      kind: 'busy',
      pointId: openCmd.pointId,
      capability: null,
      disabled: true,
      disabledReason: '上一条指令正在处理，请等待完成',
    };
  }
  if (!action) {
    return {
      label: '仅调参数',
      kind: 'disabled',
      pointId: '',
      capability: null,
      disabled: true,
      disabledReason: '该设备未配置启停控制点',
    };
  }

  let disabledReason = '';
  if (guardInfo.blocked) {
    disabledReason = guardInfo.text;
  } else if (activeMaintenanceWindow && !MAINTENANCE_ALLOWED_ACTIONS.has(action.capability)) {
    disabledReason = '检修窗口内仅允许停机或复位';
  } else if (action.highRisk && !canExecuteHighRisk) {
    disabledReason = '当前账号无远程启停权限';
  } else if (device) {
    disabledReason = isActionRelevantForRunState(action.capability, device)
      || evaluateInterlockReason(action, runStateByDeviceId, nameByDeviceId);
  }

  const label = guardInfo.locked
    ? '已锁定'
    : device?.connection === 'OFFLINE'
      ? '离线'
      : action.capability === 'STOP' || action.capability === 'STOP_UNIT_SEQUENCE'
        ? '停机'
        : action.capability === 'START' || action.capability === 'START_UNIT_SEQUENCE'
          ? '启动'
          : '复位';

  const kind: SiteControlPrimaryAction['kind'] = disabledReason
    ? 'disabled'
    : action.capability === 'STOP' || action.capability === 'STOP_UNIT_SEQUENCE'
      ? 'stop'
      : action.capability === 'START' || action.capability === 'START_UNIT_SEQUENCE'
        ? 'start'
        : 'reset';

  return {
    label,
    kind,
    pointId: action.pointId,
    capability: action.capability,
    disabled: disabledReason.length > 0,
    disabledReason,
  };
}

function buildSettingSummary(options: {
  readonly setting: DeviceControlSetting;
  readonly device: PlantDevice | undefined;
  readonly guardInfo: { readonly blocked: boolean; readonly locked: boolean; readonly text: string };
  readonly activeMaintenanceWindow: ActiveMaintenanceWindow | null | undefined;
  readonly openCmd: CommandRecord | undefined;
}): SiteControlSettingSummary {
  const { setting, device, guardInfo, activeMaintenanceWindow, openCmd } = options;
  const reading = device && setting.feedbackSourceKey ? device.reading(setting.feedbackSourceKey) : null;
  const currentNumeric = reading !== null && reading.numeric !== null ? reading.numeric : null;
  const currentText = currentNumeric !== null ? formatSettingValue(currentNumeric, setting.unit) : '未读到';
  const draftValue = clampAndRoundSetting(currentNumeric ?? setting.minimum, setting);
  const draftText = formatTelemetryDisplayValue(draftValue);
  let disabledReason = '';
  if (guardInfo.blocked) disabledReason = guardInfo.text;
  else if (activeMaintenanceWindow) disabledReason = '检修窗口内禁止调参';
  else if (openCmd) disabledReason = '上一条指令尚未完成';

  const shortText = currentNumeric !== null
    ? `设定 ${formatSettingValue(currentNumeric, setting.unit)}`
    : `调${setting.label.slice(0, 4)}`;

  return {
    pointId: setting.pointId,
    assetId: setting.assetId,
    label: setting.label,
    text: shortText,
    unit: setting.unit,
    minimum: setting.minimum,
    maximum: setting.maximum,
    step: setting.step,
    currentNumeric,
    currentText,
    draftValue,
    draftText,
    disabled: disabledReason.length > 0,
    disabledReason,
  };
}

function buildSequenceAction(options: {
  readonly target: SiteControlTarget;
  readonly guardInfo: { readonly blocked: boolean; readonly locked: boolean; readonly text: string };
  readonly running: boolean;
  readonly controlState: SiteControlState | null;
  readonly openCommands: readonly CommandRecord[];
  readonly canExecuteHighRisk: boolean;
  readonly runStateByDeviceId: ReadonlyMap<string, string>;
  readonly nameByDeviceId: ReadonlyMap<string, string>;
}): SiteControlGroupAction | null {
  const { target, guardInfo, running, controlState, openCommands, canExecuteHighRisk } = options;
  const wantCap = running ? 'STOP_UNIT_SEQUENCE' : 'START_UNIT_SEQUENCE';
  const action = target.actions.find((item) => item.capability === wantCap);
  if (!action) return null;
  const open = openCommands.some((cmd) => target.actions.some((item) => item.pointId === cmd.pointId));
  let reason = '';
  if (guardInfo.blocked) reason = guardInfo.text;
  else if (controlState?.activeMaintenanceWindow && wantCap === 'START_UNIT_SEQUENCE') reason = '检修窗口内禁止启动';
  else if (open) reason = '顺控指令正在执行';
  else if (!canExecuteHighRisk) reason = '当前账号无远程启停权限';
  else reason = evaluateInterlockReason(action, options.runStateByDeviceId, options.nameByDeviceId);
  return {
    label: guardInfo.locked ? '已锁定' : wantCap === 'STOP_UNIT_SEQUENCE' ? '停整组' : '起整组',
    kind: reason ? 'disabled' : wantCap === 'STOP_UNIT_SEQUENCE' ? 'stop' : 'start',
    assetId: target.assetId,
    pointId: action.pointId,
    capability: wantCap,
    disabled: reason.length > 0,
    disabledReason: reason,
  };
}

function groupUnitKey(target: SiteControlTarget): { readonly key: string; readonly title: string } {
  if (target.branchCode) {
    return { key: `unit:${target.branchCode}`, title: `${target.branchCode} 机组` };
  }
  return { key: 'unit:shared', title: '站内共用设备' };
}

function groupSpaceKey(target: SiteControlTarget): { readonly key: string; readonly title: string } {
  if (target.spaceId && target.spaceLabel) {
    return { key: `space:${target.spaceId}`, title: target.spaceLabel };
  }
  return { key: 'space:unassigned', title: '未分配空间' };
}

function groupTypeKey(target: SiteControlTarget): { readonly key: string; readonly title: string } {
  return { key: `type:${target.assetType}`, title: target.assetTypeLabel };
}

export function presentSiteControl(input: {
  readonly targets: readonly SiteControlTarget[];
  readonly plant: Plant;
  readonly controlState: SiteControlState | null;
  readonly commands: readonly CommandRecord[];
  readonly activeLease?: {
    readonly status: string;
    readonly expiresAt: string;
    readonly manualBackoffUntil?: string | null;
    readonly executionMode?: string;
  } | null;
  readonly canExecuteHighRisk: boolean;
  readonly canSwitchMode: boolean;
  readonly query?: string;
  readonly filter?: SiteControlStatusFilter;
  readonly groupBy?: SiteControlGroupBy;
  readonly expandedGroupIds?: readonly string[];
  readonly groupVisibleCounts?: Readonly<Record<string, number>>;
  readonly nowMs?: number;
  readonly timezone?: string;
}): SiteControlViewModel {
  const {
    targets,
    plant,
    controlState,
    commands,
    activeLease,
    canExecuteHighRisk,
    canSwitchMode,
    query = '',
    filter = 'all',
    groupBy: requestedGroupBy,
    expandedGroupIds,
    groupVisibleCounts = {},
    nowMs = Date.now(),
    timezone,
  } = input;

  const deviceById = new Map(plant.devices.map((device) => [device.deviceId, device]));
  const runStateByDeviceId = new Map<string, string>(plant.devices.map((device) => [device.deviceId, device.runState]));
  const nameByDeviceId = new Map<string, string>(plant.devices.map((device) => [device.deviceId, device.name]));
  const openCommands = commands.filter((cmd) => OPEN_COMMAND_STATUSES.has(cmd.status));

  const authorityBar = buildAuthorityBar({
    controlState,
    activeLease,
    canSwitchMode,
    nowMs,
    timezone,
  });

  if (targets.length === 0) {
    return {
      totalTargets: 0,
      layoutMode: 'solo',
      authorityBar,
      soloCards: [],
      groupBy: 'type',
      availableGroupBys: [],
      statusFilters: [
        { key: 'all', label: '全部', count: 0 },
        { key: 'running', label: '运行', count: 0 },
        { key: 'stopped', label: '待机', count: 0 },
        { key: 'attention', label: '锁定异常', count: 0 },
      ],
      activeFilter: 'all',
      query: '',
      groups: [],
      emptyMessage: '当前站点暂未开通可远程调节的设备点位。',
    };
  }

  interface EvaluatedItem {
    readonly target: SiteControlTarget;
    readonly device: PlantDevice | undefined;
    readonly guardInfo: { readonly blocked: boolean; readonly locked: boolean; readonly text: string };
    readonly isRunningNow: boolean;
    readonly isAttention: boolean;
    readonly dotTone: SiteControlRowView['dotTone'];
    readonly row: SiteControlRowView;
    readonly fullSpaceLabel: string;
    readonly settings: readonly SiteControlSettingSummary[];
    readonly secondaryAction: SiteControlPrimaryAction | null;
  }

  const evaluated: EvaluatedItem[] = targets.map((target) => {
    const device = resolvePlantDeviceForTarget(target, plant, deviceById);
    const guardInfo = hasBlockingGuard(target, device, controlState, nowMs);
    const openCmd = openCommands.find((cmd) => (
      target.actions.some((action) => action.pointId === cmd.pointId)
      || target.settings.some((setting) => setting.pointId === cmd.pointId)
    ));
    const primaryActionTarget = choosePrimaryCapability(target.actions, device);
    const primaryAction = buildActionButton({
      action: primaryActionTarget,
      target,
      device,
      guardInfo,
      controlState,
      activeMaintenanceWindow: controlState?.activeMaintenanceWindow,
      openCmd,
      canExecuteHighRisk,
      runStateByDeviceId,
      nameByDeviceId,
    });

    const otherActionTarget = target.actions.find((item) => (
      item.capability !== 'START_UNIT_SEQUENCE'
      && item.capability !== 'STOP_UNIT_SEQUENCE'
      && item.pointId !== primaryActionTarget?.pointId
    )) ?? null;
    const secondaryAction = otherActionTarget && otherActionTarget.capability === 'RESET_FAULT'
      ? buildActionButton({
        action: otherActionTarget,
        target,
        device,
        guardInfo,
        controlState,
        activeMaintenanceWindow: controlState?.activeMaintenanceWindow,
        openCmd,
        canExecuteHighRisk,
        runStateByDeviceId,
        nameByDeviceId,
      })
      : null;

    const settings = target.settings.map((setting) => buildSettingSummary({
      setting,
      device,
      guardInfo,
      activeMaintenanceWindow: controlState?.activeMaintenanceWindow,
      openCmd,
    }));

    const isFault = device?.runState === 'FAULT';
    const isOffline = !device || device.connection !== 'ONLINE';
    const isRunningNow = !isOffline && device?.runState === 'RUNNING';
    const isAttention = guardInfo.locked || isFault || isOffline;
    const dotTone: SiteControlRowView['dotTone'] = guardInfo.locked
      ? 'locked'
      : isFault
        ? 'fault'
        : isOffline
          ? 'offline'
          : isRunningNow
            ? 'running'
            : 'stopped';

    const interlockHint = !guardInfo.blocked && primaryAction.disabled && primaryAction.disabledReason.startsWith('联锁限制：')
      ? primaryAction.disabledReason.replace(/^联锁限制：/, '')
      : '';

    const sequenceAction = buildSequenceAction({
      target,
      guardInfo,
      running: isRunningNow,
      controlState,
      openCommands,
      canExecuteHighRisk,
      runStateByDeviceId,
      nameByDeviceId,
    });

    const row: SiteControlRowView = {
      assetId: target.assetId,
      primaryDeviceId: target.deviceId,
      name: target.assetName,
      assetTypeLabel: target.assetTypeLabel,
      spaceLabel: compactSpaceLabel(target.spaceLabel),
      dotTone,
      subtitle: buildLeadSubtitle(target, device, guardInfo.blocked ? guardInfo.text : ''),
      hint: interlockHint,
      inlineSetting: settings[0] ?? null,
      primaryAction,
      sequenceAction,
    };

    return {
      target,
      device,
      guardInfo,
      isRunningNow,
      isAttention,
      dotTone,
      row,
      fullSpaceLabel: target.spaceLabel,
      settings,
      secondaryAction,
    };
  });

  const layoutMode: ControlLayoutMode = targets.length <= SOLO_CONTROL_THRESHOLD ? 'solo' : 'grouped';
  if (layoutMode === 'solo') {
    const soloCards: SiteControlSoloCardView[] = evaluated.map((item) => ({
      ...item.row,
      spaceLabel: item.fullSpaceLabel,
      secondaryAction: item.secondaryAction,
      settings: item.settings,
    }));
    return {
      totalTargets: targets.length,
      layoutMode,
      authorityBar,
      soloCards,
      groupBy: 'type',
      availableGroupBys: [],
      statusFilters: [
        { key: 'all', label: '全部', count: targets.length },
        { key: 'running', label: '运行', count: evaluated.filter((item) => item.isRunningNow).length },
        { key: 'stopped', label: '待机', count: evaluated.filter((item) => !item.isRunningNow && !item.isAttention).length },
        { key: 'attention', label: '锁定异常', count: evaluated.filter((item) => item.isAttention).length },
      ],
      activeFilter: 'all',
      query: '',
      groups: [],
      emptyMessage: '',
    };
  }

  const hasUnits = evaluated.some((item) => item.target.branchCode !== null);
  const hasSpaces = evaluated.some((item) => item.target.spaceId !== null);
  const availableGroupBys: { readonly key: SiteControlGroupBy; readonly label: string }[] = [];
  if (hasUnits) availableGroupBys.push({ key: 'unit', label: '按机组' });
  if (hasSpaces) availableGroupBys.push({ key: 'space', label: '按空间' });
  availableGroupBys.push({ key: 'type', label: '按类型' });

  const groupBy: SiteControlGroupBy = requestedGroupBy && availableGroupBys.some((item) => item.key === requestedGroupBy)
    ? requestedGroupBy
    : availableGroupBys[0].key;

  const trimmedQuery = query.trim().toLowerCase();
  const queryMatched = trimmedQuery
    ? evaluated.filter((item) => (
      item.target.assetName.toLowerCase().includes(trimmedQuery)
      || item.target.assetCode.toLowerCase().includes(trimmedQuery)
      || item.target.primaryDeviceName.toLowerCase().includes(trimmedQuery)
      || item.target.spaceLabel.toLowerCase().includes(trimmedQuery)
      || item.target.assetTypeLabel.toLowerCase().includes(trimmedQuery)
    ))
    : evaluated;

  const counts = {
    all: queryMatched.length,
    running: queryMatched.filter((item) => item.isRunningNow).length,
    stopped: queryMatched.filter((item) => !item.isRunningNow && !item.isAttention).length,
    attention: queryMatched.filter((item) => item.isAttention).length,
  };

  const filtered = queryMatched.filter((item) => {
    switch (filter) {
      case 'running': return item.isRunningNow;
      case 'stopped': return !item.isRunningNow && !item.isAttention;
      case 'attention': return item.isAttention;
      case 'all': return true;
    }
  });

  const groupBuckets = new Map<string, { readonly title: string; readonly items: EvaluatedItem[] }>();
  for (const item of filtered) {
    const meta = groupBy === 'unit'
      ? groupUnitKey(item.target)
      : groupBy === 'space'
        ? groupSpaceKey(item.target)
        : groupTypeKey(item.target);
    const existing = groupBuckets.get(meta.key);
    if (existing) existing.items.push(item);
    else groupBuckets.set(meta.key, { title: meta.title, items: [item] });
  }

  const expandedSet = expandedGroupIds === undefined
    ? new Set([groupBuckets.keys().next().value].filter((item): item is string => typeof item === 'string'))
    : new Set(expandedGroupIds);

  const groups: SiteControlGroupView[] = [...groupBuckets.entries()].map(([groupId, bucket]) => {
    const runningCount = bucket.items.filter((item) => item.isRunningNow).length;
    const lockedCount = bucket.items.filter((item) => item.guardInfo.locked).length;
    const faultCount = bucket.items.filter((item) => item.device?.runState === 'FAULT').length;
    const expanded = expandedSet.has(groupId);
    const limit = groupVisibleCounts[groupId] ?? GROUP_PAGE_SIZE;
    const visibleItems = expanded ? bucket.items.slice(0, limit) : [];

    const dotTone: SiteControlGroupView['dotTone'] = faultCount > 0
      ? 'fault'
      : runningCount > 0
        ? 'running'
        : lockedCount === bucket.items.length
          ? 'locked'
          : 'stopped';

    const summaryParts: string[] = [];
    if (runningCount > 0) summaryParts.push(`${runningCount}/${bucket.items.length} 运行`);
    else if (lockedCount > 0) summaryParts.push(`${lockedCount} 台锁定`);
    else summaryParts.push('全组待机');
    if (lockedCount > 0 && runningCount > 0) summaryParts.push(`${lockedCount} 台锁定`);

    let unitAction: SiteControlGroupAction | null = null;
    if (groupBy === 'unit') {
      const seqCarrier = bucket.items.find((item) => item.target.actions.some(
        (action) => action.capability === 'START_UNIT_SEQUENCE' || action.capability === 'STOP_UNIT_SEQUENCE',
      ));
      if (seqCarrier) {
        const wantCap = runningCount > 0 ? 'STOP_UNIT_SEQUENCE' : 'START_UNIT_SEQUENCE';
        const seqAction = seqCarrier.target.actions.find((action) => action.capability === wantCap);
        if (seqAction) {
          const openSeq = openCommands.find((cmd) => cmd.pointId === seqAction.pointId);
          let reason = '';
          if (seqCarrier.guardInfo.blocked) reason = seqCarrier.guardInfo.text;
          else if (controlState?.activeMaintenanceWindow && wantCap === 'START_UNIT_SEQUENCE') reason = '检修窗口内禁止启动';
          else if (openSeq) reason = '顺控指令正在执行';
          else if (!canExecuteHighRisk) reason = '当前账号无远程启停权限';
          else reason = evaluateInterlockReason(seqAction, runStateByDeviceId, nameByDeviceId);

          unitAction = {
            label: lockedCount === bucket.items.length
              ? '已锁定'
              : wantCap === 'STOP_UNIT_SEQUENCE'
                ? '停整组'
                : '起整组',
            kind: reason ? 'disabled' : wantCap === 'STOP_UNIT_SEQUENCE' ? 'stop' : 'start',
            assetId: seqCarrier.target.assetId,
            pointId: seqAction.pointId,
            capability: wantCap,
            disabled: reason.length > 0,
            disabledReason: reason,
          };
        }
      }
    }

    return {
      groupId,
      title: bucket.title,
      dotTone,
      summary: summaryParts.join(' · '),
      totalCount: bucket.items.length,
      expanded,
      unitAction,
      rows: visibleItems.map((item) => item.row),
      remainingCount: expanded ? Math.max(0, bucket.items.length - visibleItems.length) : 0,
    };
  });

  const emptyMessage = groups.length === 0
    ? trimmedQuery
      ? `没有找到包含「${query.trim()}」的可控设备`
      : '当前筛选条件下没有设备'
    : '';

  return {
    totalTargets: targets.length,
    layoutMode,
    authorityBar,
    soloCards: [],
    groupBy,
    availableGroupBys,
    statusFilters: [
      { key: 'all', label: '全部', count: counts.all },
      { key: 'running', label: '运行', count: counts.running },
      { key: 'stopped', label: '待机', count: counts.stopped },
      { key: 'attention', label: '锁定异常', count: counts.attention },
    ],
    activeFilter: filter,
    query,
    groups,
    emptyMessage,
  };
}
