import type { EquipmentKind, EquipmentStatus } from '../../../components/hvac/equipment-symbol-model.ts';
import { EQUIPMENT_STATE_LABELS, resolveEquipmentStatus } from '../../../components/hvac/equipment-symbol-model.ts';
import type { HydraulicAnomaly, HydraulicNodeView } from './hydraulic-schematic-model.ts';
import { isRunning, type PlantCategory, type PlantReading, type PlantUnit, type PlantView } from './plant-model.ts';

// What the realtime process diagram draws: one small card per equipment group on the two water loops, the
// plant's electricity split by equipment group, and the short list of things the operator should look at.

export const FLOW_EQUIPMENT_KIND: Readonly<Partial<Record<PlantCategory, EquipmentKind>>> = {
  CHILLER: 'chiller',
  CHILLED_WATER_PUMP: 'chilled-water-pump',
  COOLING_WATER_PUMP: 'condenser-pump',
  COOLING_TOWER: 'cooling-tower',
};

/**
 * The one symbol state every plant view draws (实时运行, 运行控制, 设备台账). Offline or unregistered means the state
 * is unknown, never the last state seen; a command on its way is a layer over the base state, so the control page
 * shows the same base state as the realtime page.
 */
export function plantEquipmentStatus(
  unit: Pick<PlantUnit, 'connection' | 'runState'> | undefined,
  locked: boolean,
  commandPending = false,
): EquipmentStatus {
  if (!unit || unit.connection === 'OFFLINE') return resolveEquipmentStatus({ runState: null, commandPending });
  return resolveEquipmentStatus({ runState: unit.runState === 'UNKNOWN' ? null : unit.runState, locked, commandPending });
}

export interface FlowTile {
  readonly deviceId: string;
  readonly assetId?: string | null;
  readonly memberDeviceIds?: readonly string[];
  readonly name: string;
  readonly status: EquipmentStatus;
  /** "CWP-03，故障" — the tile's accessible name. */
  readonly label: string;
}

/** Resolve a schematic tile's control target across primary device ID, member device IDs, and shared Asset ID. */
export function resolveTargetForTile<T>(
  tile: Pick<FlowTile, 'deviceId' | 'assetId' | 'memberDeviceIds'>,
  targetByDeviceId: ReadonlyMap<string, T>,
  targetByAssetId: ReadonlyMap<string, T>,
): T | undefined {
  const direct = targetByDeviceId.get(tile.deviceId);
  if (direct !== undefined) return direct;
  if (tile.memberDeviceIds) {
    for (const memberId of tile.memberDeviceIds) {
      const match = targetByDeviceId.get(memberId);
      if (match !== undefined) return match;
    }
  }
  if (tile.assetId) {
    return targetByAssetId.get(tile.assetId);
  }
  return undefined;
}

/** Collect every device ID and non-null Asset ID represented by drawn schematic nodes. */
export function collectDrawnNodeIds(
  nodes: readonly { readonly device: Pick<PlantUnit, 'deviceId' | 'assetId'> & { readonly deviceIds?: readonly string[] } }[],
): { readonly drawnDeviceIds: ReadonlySet<string>; readonly drawnAssetIds: ReadonlySet<string> } {
  const drawnDeviceIds = new Set<string>();
  const drawnAssetIds = new Set<string>();
  for (const { device } of nodes) {
    const members = device.deviceIds && device.deviceIds.length > 0 ? device.deviceIds : [device.deviceId];
    for (const id of members) drawnDeviceIds.add(id);
    if (device.assetId !== null) drawnAssetIds.add(device.assetId);
  }
  return { drawnDeviceIds, drawnAssetIds };
}

export type FlowNoteTone = 'neutral' | 'fault' | 'muted';

export interface FlowGroup {
  readonly title: string;
  readonly kind: EquipmentKind;
  readonly tiles: readonly FlowTile[];
  readonly running: number;
  /** One line under the tiles: the fault, else the running machines' lead reading. */
  readonly note: { readonly text: string; readonly tone: FlowNoteTone } | null;
}

function readingText(reading: PlantReading): string {
  return reading.unit ? `${reading.display} ${reading.unit}` : reading.display;
}

export function flowGroup(
  title: string,
  kind: EquipmentKind,
  nodes: readonly HydraulicNodeView[],
  lockedAssetIds: ReadonlySet<string>,
  commandingDeviceIds?: ReadonlySet<string>,
): FlowGroup {
  const tiles = nodes.map(({ device }) => {
    const memberDeviceIds = device.deviceIds && device.deviceIds.length > 0 ? device.deviceIds : [device.deviceId];
    const status = plantEquipmentStatus(
      device,
      device.assetId !== null && lockedAssetIds.has(device.assetId),
      commandingDeviceIds ? memberDeviceIds.some((id) => commandingDeviceIds.has(id)) : false,
    );
    return {
      deviceId: device.deviceId,
      assetId: device.assetId,
      memberDeviceIds,
      name: device.name,
      status,
      label: `${device.name}，${EQUIPMENT_STATE_LABELS[status.state]}`,
    };
  });
  const running = nodes.filter((node) => isRunning(node.device)).length;
  const fault = nodes.find((node) => node.device.connection !== 'OFFLINE' && node.device.runState === 'FAULT');
  const offline = nodes.find((node) => node.device.connection === 'OFFLINE');
  let note: FlowGroup['note'] = null;
  if (fault) {
    note = { text: `${fault.device.name} 故障`, tone: 'fault' };
  } else if (offline) {
    note = { text: `${offline.device.name} 离线`, tone: 'muted' };
  } else {
    const readings = nodes
      .filter((node) => isRunning(node.device) && node.primaryReading?.state === 'PRESENT')
      .map((node) => node.primaryReading!)
      .slice(0, 2);
    if (readings.length > 0) {
      const unit = readings[0].unit;
      const sameUnit = readings.every((reading) => reading.unit === unit);
      const values = sameUnit
        ? `${readings.map((reading) => reading.display).join(' · ')}${unit ? ` ${unit}` : ''}`
        : readings.map(readingText).join(' · ');
      note = { text: `${readings[0].label} ${values}`, tone: 'neutral' };
    } else if (nodes.length > 0 && running === 0) {
      note = { text: '全部停止', tone: 'muted' };
    }
  }
  return { title, kind, tiles, running, note };
}

export interface PlantIssue {
  readonly key: string;
  readonly severity: 'critical' | 'minor';
  readonly title: string;
  readonly deviceId: string;
}

const EQUIPMENT_CATEGORIES: ReadonlySet<PlantCategory> = new Set(['CHILLER', 'CHILLED_WATER_PUMP', 'COOLING_WATER_PUMP', 'COOLING_TOWER']);

/** Faulted or offline machines first, then the water-loop anomalies the schematic model found. */
export function plantIssues(plant: Pick<PlantView, 'units'>, anomalies: readonly HydraulicAnomaly[]): readonly PlantIssue[] {
  const issues: PlantIssue[] = [];
  for (const unit of plant.units) {
    if (!EQUIPMENT_CATEGORIES.has(unit.category)) continue;
    if (unit.connection === 'OFFLINE') {
      issues.push({ key: `offline:${unit.unitId}`, severity: 'minor', title: `${unit.name} 离线`, deviceId: unit.deviceId });
    } else if (unit.runState === 'FAULT') {
      issues.push({ key: `fault:${unit.unitId}`, severity: 'critical', title: unit.faultCode ? `${unit.name} 故障 ${unit.faultCode}` : `${unit.name} 故障`, deviceId: unit.deviceId });
    }
  }
  for (const anomaly of anomalies) {
    issues.push({ key: `anomaly:${anomaly.code}:${anomaly.deviceId}`, severity: anomaly.severity === 'destructive' ? 'critical' : 'minor', title: anomaly.title, deviceId: anomaly.deviceId });
  }
  return issues.sort((left, right) => (left.severity === right.severity ? 0 : left.severity === 'critical' ? -1 : 1));
}
