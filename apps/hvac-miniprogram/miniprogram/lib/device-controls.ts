/**
 * 运行 · 设备 (第十九轮): control sits on the device list itself. Each device row carries its own
 * switch and set-point chip, and the chiller groups (机组) sit above as tiles that start or stop a
 * whole group. Pure: no wx, so the tests can import it.
 */
import type { SiteControlGroupAction, SiteControlRowView, SiteControlViewModel } from './site-control';

export interface DeviceSetChip {
  readonly assetId: string;
  readonly pointId: string;
  readonly text: string;
  readonly disabled: boolean;
  readonly reason: string;
}

export interface DeviceControlCell {
  readonly assetId: string;
  readonly pointId: string;
  /** switch: start/stop; reset: a fault to clear; busy: a command in flight; none: nothing to press. */
  readonly kind: 'switch' | 'reset' | 'busy' | 'none';
  readonly on: boolean;
  readonly disabled: boolean;
  readonly reason: string;
  readonly hint: string;
  readonly setting: DeviceSetChip | null;
}

export function controlCell(row: SiteControlRowView): DeviceControlCell {
  const action = row.primaryAction;
  const on = row.dotTone === 'running';
  const seq = row.sequenceAction;
  if (seq !== null && (action.pointId === '' || action.kind === 'disabled')) {
    // A 机组 starts and stops as a sequence: its switch is 一键启停.
    return {
      assetId: seq.assetId,
      pointId: seq.pointId,
      kind: action.kind === 'busy' ? 'busy' : 'switch',
      on,
      disabled: seq.disabled,
      reason: seq.disabledReason,
      hint: seq.disabled && seq.disabledReason !== '顺控指令正在执行' ? seq.disabledReason : '',
      setting: null,
    };
  }
  const kind: DeviceControlCell['kind'] = action.kind === 'busy'
    ? 'busy'
    : action.kind === 'reset'
      ? 'reset'
      : action.pointId === ''
        ? 'none'
        : 'switch';
  const setting = row.inlineSetting;
  return {
    assetId: row.assetId,
    pointId: action.pointId,
    kind,
    on,
    disabled: action.disabled,
    reason: action.disabledReason,
    hint: row.hint || (action.disabled && action.kind !== 'busy' ? action.disabledReason : ''),
    setting: setting === null ? null : {
      assetId: setting.assetId,
      pointId: setting.pointId,
      text: setting.currentNumeric !== null ? setting.currentText : `调${setting.label.slice(0, 4)}`,
      disabled: setting.disabled,
      reason: setting.disabledReason,
    },
  };
}

function allRows(view: SiteControlViewModel): readonly SiteControlRowView[] {
  return view.layoutMode === 'solo' ? view.soloCards : view.groups.flatMap((group) => group.rows);
}

/**
 * Every control row by its asset and by the device it controls, so a device row (a 机组 by its
 * asset, a single device by its device) can carry its own switch.
 */
export function controlCellsByDevice(view: SiteControlViewModel | null): Readonly<Record<string, DeviceControlCell>> {
  const cells: Record<string, DeviceControlCell> = {};
  if (view === null) return cells;
  for (const row of allRows(view)) {
    const cell = controlCell(row);
    if (row.assetId && cells[`asset:${row.assetId}`] === undefined) cells[`asset:${row.assetId}`] = cell;
    if (row.primaryDeviceId && cells[row.primaryDeviceId] === undefined) cells[row.primaryDeviceId] = cell;
  }
  return cells;
}

/** The control for a listed device: its asset first (a 机组 is listed by its unit), then the device. */
export function cellFor(cells: Readonly<Record<string, DeviceControlCell>>, device: { readonly deviceId: string; readonly unitId?: string }): DeviceControlCell | null {
  return (device.unitId ? cells[`asset:${device.unitId}`] : undefined) ?? cells[device.deviceId] ?? null;
}

export interface UnitTile {
  readonly groupId: string;
  readonly name: string;
  readonly state: 'running' | 'standby' | 'busy' | 'locked';
  /** How full the tile is: the group's chiller load, or the share of its devices running. */
  readonly fill: number;
  readonly value: string;
  readonly action: SiteControlGroupAction | null;
}

interface ChillerLoad {
  readonly deviceId: string;
  readonly unitId: string;
  readonly fill: number;
  readonly value: string;
}

/** The 机组 tiles: every asset that starts and stops as a sequence, in name order. */
export function presentUnitTiles(view: SiteControlViewModel | null, chillers: readonly ChillerLoad[]): readonly UnitTile[] {
  if (view === null) return [];
  return allRows(view)
    .filter((row) => row.sequenceAction !== null)
    .slice()
    .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
    .map((row) => {
      const action = row.sequenceAction!;
      const busy = row.primaryAction.kind === 'busy' || action.disabledReason === '顺控指令正在执行';
      const running = row.dotTone === 'running';
      const chiller = chillers.find((each) => each.unitId === row.assetId || each.deviceId === row.primaryDeviceId);
      const state: UnitTile['state'] = busy ? 'busy' : row.dotTone === 'locked' ? 'locked' : running ? 'running' : 'standby';
      const fill = state === 'running' ? (chiller && chiller.fill > 0 ? chiller.fill : 100) : 0;
      const value = state === 'busy' ? '执行中'
        : state === 'locked' ? '已锁定'
          : state === 'standby' ? '备用'
            : chiller && /%$/.test(chiller.value) ? chiller.value : '运行';
      return { groupId: row.assetId, name: row.name, state, fill, value, action };
    });
}

/** Control rows whose device is not in the device list, so their switches still show somewhere. */
export function unlistedControlRows(
  view: SiteControlViewModel | null,
  listedDeviceIds: ReadonlySet<string>,
): readonly { readonly deviceId: string; readonly name: string; readonly detail: string; readonly control: DeviceControlCell }[] {
  if (view === null) return [];
  return allRows(view)
    .filter((row) => row.sequenceAction === null && row.primaryDeviceId !== '' && !listedDeviceIds.has(row.primaryDeviceId) && !listedDeviceIds.has(`asset:${row.assetId}`))
    .map((row) => ({ deviceId: row.primaryDeviceId, name: row.name, detail: row.subtitle, control: controlCell(row) }));
}

/** Puts each device row's own switch and set-point chip on it. */
export function withControls<D extends { readonly deviceId: string; readonly unitId?: string }, G extends { readonly devices: readonly D[] }>(
  groups: readonly G[],
  cells: Readonly<Record<string, DeviceControlCell>>,
): readonly (Omit<G, 'devices'> & { readonly devices: readonly (D & { readonly control: DeviceControlCell | null })[] })[] {
  return groups.map((group) => ({
    ...group,
    devices: group.devices.map((device) => ({ ...device, control: cellFor(cells, device) })),
  }));
}
