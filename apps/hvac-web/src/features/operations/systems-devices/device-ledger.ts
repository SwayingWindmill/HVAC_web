import type { EquipmentKind, EquipmentStatus } from '../../../components/hvac/equipment-symbol-model.ts';
import { EQUIPMENT_CATEGORIES, PLANT_CATEGORY_LABELS, PLANT_CATEGORY_ORDER, type PlantCategory } from '../../../domain/plantTopology.ts';
import type { PlantDevice, PlantUnit } from '../realtime/plant-model';
import { FLOW_EQUIPMENT_KIND, plantEquipmentStatus } from '../realtime/process-flow-model.ts';

/** Offline, partially offline across bound devices, in fault, or reporting stale data. */
export function needsAttention(device: PlantUnit | PlantDevice): boolean {
  const partialOffline = 'offlineMemberCount' in device && device.offlineMemberCount > 0;
  return device.connection === 'OFFLINE' || partialOffline || device.runState === 'FAULT' || device.hasStaleData;
}

export function deviceLocation(device: PlantUnit | PlantDevice): string {
  const members = 'members' in device ? device.members : [device];
  for (const member of members) {
    if (member.row.space.state === 'bound') return member.row.space.space.displayName;
  }
  return '未登记';
}

/** The Asset the unit is bound to; work orders about equipment reference it. */
export function boundAssetId(device: PlantUnit | PlantDevice): string | null {
  return device.assetId ?? (device.row.binding.state === 'bound' ? device.row.binding.asset.id : null);
}

/** Merged `key:value` tag tokens from all bound Devices and their bound Asset(s). */
export function deviceTagTokens(device: PlantUnit | PlantDevice): string[] {
  const tokens = new Set<string>();
  const addTags = (tags?: Readonly<Record<string, string>>) => {
    if (!tags) return;
    for (const [key, value] of Object.entries(tags)) {
      tokens.add(`${key}:${value}`);
    }
  };
  const members = 'members' in device ? device.members : [device];
  for (const member of members) {
    addTags(member.row.device.tags);
    if (member.row.binding.state === 'bound') {
      addTags(member.row.binding.asset.tags);
    } else if (member.row.binding.state === 'multi-bound') {
      for (const item of member.row.binding.bindings) {
        addTags(item.asset.tags);
      }
    }
  }
  return Array.from(tokens).sort((left, right) => left.localeCompare(right, 'zh-CN', { numeric: true }));
}

// ── The device directory: the left column of the devices page ─────────────────────────────────────

/** What is wrong with a device, most serious first. Each kind is one sentence on the page. */
export type DeviceIssueKind = 'fault' | 'offline' | 'locked' | 'partial-offline' | 'stale';

const ISSUE_RANK: Readonly<Record<DeviceIssueKind, number>> = { fault: 0, offline: 1, locked: 2, 'partial-offline': 3, stale: 4 };

export const DEVICE_ISSUE_LABELS: Readonly<Record<DeviceIssueKind, string>> = {
  fault: '故障',
  offline: '离线',
  locked: '检修锁定',
  'partial-offline': '部分离线',
  stale: '读数过期',
};

export interface DeviceIssue {
  readonly kind: DeviceIssueKind;
  readonly label: string;
}

/** An offline unit has no fault or lock to report: its state is unknown, so only "offline" is said. */
export function deviceIssues(unit: PlantUnit, locked: boolean): DeviceIssue[] {
  const kinds: DeviceIssueKind[] = [];
  if (unit.connection === 'OFFLINE') {
    kinds.push('offline');
  } else {
    if (unit.runState === 'FAULT') kinds.push('fault');
    if (locked) kinds.push('locked');
    if (unit.offlineMemberCount > 0) kinds.push('partial-offline');
    if (unit.hasStaleData) kinds.push('stale');
  }
  return kinds.map((kind) => ({
    kind,
    label: kind === 'fault' && unit.faultCode ? `故障 ${unit.faultCode}` : DEVICE_ISSUE_LABELS[kind],
  }));
}

export interface DirectoryEntry {
  readonly unit: PlantUnit;
  /** The equipment symbol to draw; null for meters, sensors and other devices that never run. */
  readonly kind: EquipmentKind | null;
  readonly status: EquipmentStatus;
  readonly issues: readonly DeviceIssue[];
}

export interface DirectoryGroup {
  readonly key: 'attention' | PlantCategory;
  readonly title: string;
  readonly entries: readonly DirectoryEntry[];
}

export interface DeviceDirectory {
  readonly groups: readonly DirectoryGroup[];
  /** Units matching the search, across all groups. */
  readonly shown: number;
  readonly total: number;
  readonly attention: number;
}

function deviceMatches(unit: PlantUnit, query: string): boolean {
  if (!query) return true;
  const haystack = [
    unit.name,
    deviceLocation(unit),
    PLANT_CATEGORY_LABELS[unit.category],
    ...unit.members.map((member) => member.row.device.displayName),
    ...deviceTagTokens(unit),
  ];
  return haystack.some((text) => text.toLowerCase().includes(query));
}

function entryFor(unit: PlantUnit, lockedAssetIds: ReadonlySet<string>): DirectoryEntry {
  const assetId = boundAssetId(unit);
  const locked = assetId !== null && lockedAssetIds.has(assetId);
  return {
    unit,
    kind: FLOW_EQUIPMENT_KIND[unit.category] ?? null,
    status: plantEquipmentStatus(unit, locked && EQUIPMENT_CATEGORIES.has(unit.category)),
    issues: deviceIssues(unit, locked),
  };
}

/**
 * Devices that need a person come first, worst first, then every other device by category in plant order.
 * A device sits in one group only, so the directory never lists it twice.
 */
export function buildDeviceDirectory(
  units: readonly PlantUnit[],
  options: { readonly query?: string; readonly lockedAssetIds?: ReadonlySet<string> } = {},
): DeviceDirectory {
  const query = options.query?.trim().toLowerCase() ?? '';
  const locked = options.lockedAssetIds ?? new Set<string>();
  const entries = units.map((unit) => entryFor(unit, locked));
  const attention = entries.filter((entry) => entry.issues.length > 0);
  const shown = entries.filter((entry) => deviceMatches(entry.unit, query));
  const rank = (entry: DirectoryEntry) => ISSUE_RANK[entry.issues[0].kind];
  const attentionShown = shown
    .filter((entry) => entry.issues.length > 0)
    .sort((left, right) => rank(left) - rank(right) || left.unit.name.localeCompare(right.unit.name, 'zh-CN', { numeric: true }));
  const groups: DirectoryGroup[] = [];
  if (attentionShown.length > 0) groups.push({ key: 'attention', title: '需要处理', entries: attentionShown });
  for (const category of PLANT_CATEGORY_ORDER) {
    const inCategory = shown.filter((entry) => entry.unit.category === category && entry.issues.length === 0);
    if (inCategory.length > 0) groups.push({ key: category, title: PLANT_CATEGORY_LABELS[category], entries: inCategory });
  }
  return { groups, shown: shown.length, total: units.length, attention: attention.length };
}

/** The device the page opens on when the URL names none: the worst problem, else the first device listed. */
export function defaultDeviceId(directory: DeviceDirectory): string | undefined {
  return directory.groups[0]?.entries[0]?.unit.deviceId;
}
