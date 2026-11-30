// State logic for the equipment symbol set (DESIGN.md §4.3.3 item 1, §5.4).
// Every state is told apart three ways: brightness against the canvas, a shape cue and a Chinese label.
// Colour carries meaning only for an abnormal state (fault); running and stopped stay neutral.

export type EquipmentKind = 'chiller' | 'chilled-water-pump' | 'condenser-pump' | 'cooling-tower' | 'valve' | 'pipe';

export type EquipmentState = 'running' | 'stopped' | 'fault' | 'locked' | 'commanding' | 'unknown';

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
  locked: '锁定',
  commanding: '下发中',
  unknown: '无数据',
};

/** How bright the body sits against the canvas: running is lit, stopped and unknown recede. */
export type EquipmentBrightness = 'lit' | 'dim' | 'none';

/** The shape cue drawn on the symbol's corner. */
export type EquipmentBadge = 'none' | 'fault' | 'lock' | 'pulse';

export interface EquipmentStateStyle {
  readonly brightness: EquipmentBrightness;
  readonly outline: 'solid' | 'dashed';
  readonly badge: EquipmentBadge;
  /** Semantic tone; only fault is coloured as a problem, commanding borrows the in-progress indigo. */
  readonly tone: 'neutral' | 'fault' | 'progress';
}

const STYLES: Readonly<Record<EquipmentState, EquipmentStateStyle>> = {
  running: { brightness: 'lit', outline: 'solid', badge: 'none', tone: 'neutral' },
  stopped: { brightness: 'dim', outline: 'solid', badge: 'none', tone: 'neutral' },
  fault: { brightness: 'dim', outline: 'solid', badge: 'fault', tone: 'fault' },
  locked: { brightness: 'dim', outline: 'solid', badge: 'lock', tone: 'neutral' },
  commanding: { brightness: 'dim', outline: 'dashed', badge: 'pulse', tone: 'progress' },
  unknown: { brightness: 'none', outline: 'dashed', badge: 'none', tone: 'neutral' },
};

export function equipmentStateStyle(state: EquipmentState): EquipmentStateStyle {
  return STYLES[state];
}

export interface EquipmentStateInput {
  /** Controller run state as reported (RUNNING, STOPPED, STANDBY, FAULT, OPEN, CLOSED, …), or null when unread. */
  readonly runState: string | null | undefined;
  readonly fault?: boolean;
  /** The device is locked out of remote control (manual, maintenance or safety lock). */
  readonly locked?: boolean;
  /** A command to this device has been submitted and has not settled yet. */
  readonly commandPending?: boolean;
}

const RUNNING_STATES = new Set(['RUNNING', 'OPEN', 'OPENING', 'ON']);
const STOPPED_STATES = new Set(['STOPPED', 'STANDBY', 'CLOSED', 'CLOSING', 'OFF']);

/**
 * One displayed state from the separate facts. Precedence: fault (needs action) → command in progress
 * (the operator is waiting on it) → locked → run / stop → unknown when the run state is not readable.
 */
export function resolveEquipmentState(input: EquipmentStateInput): EquipmentState {
  const runState = input.runState?.trim().toUpperCase() ?? '';
  if (input.fault || runState === 'FAULT') return 'fault';
  if (input.commandPending) return 'commanding';
  if (input.locked) return 'locked';
  if (RUNNING_STATES.has(runState)) return 'running';
  if (STOPPED_STATES.has(runState)) return 'stopped';
  return 'unknown';
}

/** Accessible name: "1# 冷机 运行". */
export function equipmentAccessibleName(kind: EquipmentKind, state: EquipmentState, name?: string): string {
  return `${name?.trim() || EQUIPMENT_KIND_LABELS[kind]} ${EQUIPMENT_STATE_LABELS[state]}`;
}

export type EquipmentSymbolSize = 'sm' | 'md' | 'lg';

/** Rendered edge length in px; md is the 1440 default, sm fits a 36px dense row, lg a plant diagram node. */
export const EQUIPMENT_SYMBOL_PX: Readonly<Record<EquipmentSymbolSize, number>> = { sm: 24, md: 32, lg: 48 };
