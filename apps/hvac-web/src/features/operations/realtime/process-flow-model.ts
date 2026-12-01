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

/** Offline means the state is unknown, never the last state seen. */
export function plantEquipmentStatus(unit: Pick<PlantUnit, 'connection' | 'runState'>, locked: boolean): EquipmentStatus {
  if (unit.connection === 'OFFLINE') return resolveEquipmentStatus({ runState: null });
  return resolveEquipmentStatus({ runState: unit.runState === 'UNKNOWN' ? null : unit.runState, locked });
}

export interface FlowTile {
  readonly deviceId: string;
  readonly name: string;
  readonly status: EquipmentStatus;
  /** "CWP-03，故障" — the tile's accessible name. */
  readonly label: string;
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
): FlowGroup {
  const tiles = nodes.map(({ device }) => {
    const status = plantEquipmentStatus(device, device.assetId !== null && lockedAssetIds.has(device.assetId));
    return { deviceId: device.deviceId, name: device.name, status, label: `${device.name}，${EQUIPMENT_STATE_LABELS[status.state]}` };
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

const POWER_SPLIT: readonly { readonly category: PlantCategory; readonly label: string; readonly key: string }[] = [
  { category: 'CHILLER', label: '冷水机组', key: 'chiller.power' },
  { category: 'CHILLED_WATER_PUMP', label: '冷冻泵', key: 'chwp.power' },
  { category: 'COOLING_WATER_PUMP', label: '冷却泵', key: 'cwp.power' },
  { category: 'COOLING_TOWER', label: '冷却塔', key: 'cooling_tower.power' },
];

export interface PowerShare {
  readonly key: string;
  readonly label: string;
  readonly kw: number;
  readonly share: number;
}

export interface PowerSplit {
  readonly shares: readonly PowerShare[];
  readonly totalKw: number;
  /** Groups that have machines but no current power reading, so their share is unknown. */
  readonly unmetered: readonly string[];
}

/**
 * The plant's power by equipment group, summed from each machine's own current power reading. The part of the
 * plant meter the machine meters do not explain is shown as 其他; without any machine meter there is no split.
 */
export function powerSplit(plant: Pick<PlantView, 'units' | 'totalPower'>): PowerSplit | null {
  const shares: { key: string; label: string; kw: number }[] = [];
  const unmetered: string[] = [];
  for (const group of POWER_SPLIT) {
    const units = plant.units.filter((unit) => unit.category === group.category);
    if (units.length === 0) continue;
    let kw = 0;
    let metered = false;
    for (const unit of units) {
      const reading = unit.reading(group.key);
      if (reading?.current && reading.numeric !== null) {
        kw += reading.numeric;
        metered = true;
      }
    }
    if (metered) shares.push({ key: group.category, label: group.label, kw });
    else unmetered.push(group.label);
  }
  if (shares.length === 0) return null;
  const metered = shares.reduce((sum, share) => sum + share.kw, 0);
  const plantKw = plant.totalPower?.current && plant.totalPower.numeric !== null ? plant.totalPower.numeric : null;
  if (plantKw !== null && plantKw - metered > Math.max(1, plantKw * 0.02)) {
    shares.push({ key: 'OTHER', label: '其他', kw: plantKw - metered });
  }
  const totalKw = shares.reduce((sum, share) => sum + share.kw, 0);
  return {
    shares: shares.map((share) => ({ ...share, share: totalKw > 0 ? share.kw / totalKw : 0 })),
    totalKw,
    unmetered,
  };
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
