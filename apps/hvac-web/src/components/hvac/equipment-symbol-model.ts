// State logic for the equipment symbol set (DESIGN.md §4.3.3 item 1, §5.4), matching the control-page mockup's
// "设备符号 × 状态" legend. Every state is told apart three ways: its colour, a shape cue (border style, corner badge)
// and a Chinese word. Running is green, fault red, locked amber; stopped and unknown stay grey, so a standby unit never
// reads as a problem (red means fault everywhere on the platform, never "stopped"). A command in progress is an
// overlay (primary ring + clock badge) on top of the underlying state, never a state of its own.

export type EquipmentKind = 'chiller' | 'chilled-water-pump' | 'condenser-pump' | 'cooling-tower' | 'valve' | 'pipe';

export type EquipmentState = 'running' | 'stopped' | 'fault' | 'locked' | 'unknown';

export interface EquipmentStatus {
  readonly state: EquipmentState;
  /** A command to this device has been submitted and has not settled yet. */
  readonly commanding: boolean;
}

export const EQUIPMENT_KIND_LABELS: Readonly<Record<EquipmentKind, string>> = {
  chiller: '冷机',
  'chilled-water-pump': '冷冻泵',
  'condenser-pump': '冷却泵',
  'cooling-tower': '冷却塔',
  valve: '阀门',
  pipe: '水管',
};

export const EQUIPMENT_STATE_LABELS: Readonly<Record<EquipmentState, string>> = {
  running: '运行',
  stopped: '停止',
  fault: '故障',
  locked: '检修锁定',
  unknown: '无数据',
};

export const EQUIPMENT_COMMANDING_LABEL = '下发中';

/** Tile fill: green for running, red for fault, amber for locked; muted / none stay grey. */
export type EquipmentSurface = 'running' | 'muted' | 'fault' | 'locked' | 'none';

export interface EquipmentTileStyle {
  readonly surface: EquipmentSurface;
  readonly border: 'none' | 'solid' | 'dashed' | 'dotted';
  readonly badge: 'none' | 'fault' | 'lock';
  /** The colour family of the border, badge and state word. */
  readonly tone: 'neutral' | 'running' | 'fault' | 'locked';
}

const STYLES: Readonly<Record<EquipmentState, EquipmentTileStyle>> = {
  running: { surface: 'running', border: 'solid', badge: 'none', tone: 'running' },
  stopped: { surface: 'muted', border: 'dashed', badge: 'none', tone: 'neutral' },
  fault: { surface: 'fault', border: 'solid', badge: 'fault', tone: 'fault' },
  locked: { surface: 'locked', border: 'solid', badge: 'lock', tone: 'locked' },
  unknown: { surface: 'none', border: 'dotted', badge: 'none', tone: 'neutral' },
};

export function equipmentTileStyle(state: EquipmentState): EquipmentTileStyle {
  return STYLES[state];
}

/** The clock badge takes the top-right corner unless the state already has a badge there. */
export function commandBadgeCorner(state: EquipmentState): 'top-right' | 'bottom-right' {
  return STYLES[state].badge === 'none' ? 'top-right' : 'bottom-right';
}

export interface EquipmentStateInput {
  /** Controller run state as reported (RUNNING, STOPPED, STANDBY, FAULT, OPEN, CLOSED, …), or null when unread. */
  readonly runState: string | null | undefined;
  readonly fault?: boolean;
  /** The device is locked out for maintenance or by a safety interlock. */
  readonly locked?: boolean;
  readonly commandPending?: boolean;
}

const RUNNING_STATES = new Set(['RUNNING', 'OPEN', 'OPENING', 'ON']);
const STOPPED_STATES = new Set(['STOPPED', 'STANDBY', 'CLOSED', 'CLOSING', 'OFF']);

/** Precedence of the underlying state: fault → locked → run / stop → unknown. A pending command overlays any of them. */
export function resolveEquipmentStatus(input: EquipmentStateInput): EquipmentStatus {
  const runState = input.runState?.trim().toUpperCase() ?? '';
  const commanding = input.commandPending === true;
  if (input.fault || runState === 'FAULT') return { state: 'fault', commanding };
  if (input.locked) return { state: 'locked', commanding };
  if (RUNNING_STATES.has(runState)) return { state: 'running', commanding };
  if (STOPPED_STATES.has(runState)) return { state: 'stopped', commanding };
  return { state: 'unknown', commanding };
}

/** The visible words: "运行", "停止 · 下发中", or a caller's command step such as "待现场确认". */
export function equipmentStatusText(status: EquipmentStatus, commandLabel: string = EQUIPMENT_COMMANDING_LABEL): string {
  const word = EQUIPMENT_STATE_LABELS[status.state];
  return status.commanding ? `${word} · ${commandLabel}` : word;
}

/** Accessible name: "1# 冷机 运行 · 下发中". */
export function equipmentAccessibleName(kind: EquipmentKind, status: EquipmentStatus, name?: string): string {
  return `${name?.trim() || EQUIPMENT_KIND_LABELS[kind]} ${equipmentStatusText(status)}`;
}

export type EquipmentSymbolSize = 'md' | 'lg';

/** Tile edge in px: 36 in rows and lists, 52 for a plant diagram node. */
export const EQUIPMENT_TILE_PX: Readonly<Record<EquipmentSymbolSize, number>> = { md: 36, lg: 52 };
