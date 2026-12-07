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

/** Every control row by the telemetry device it shows, so a device row can carry its own switch. */
export function controlCellsByDevice(view: SiteControlViewModel | null): Readonly<Record<string, DeviceControlCell>> {
  const cells: Record<string, DeviceControlCell> = {};
  if (view === null) return cells;
  const rows: SiteControlRowView[] = view.layoutMode === 'solo'
    ? [...view.soloCards]
    : view.groups.flatMap((group) => group.rows);
  for (const row of rows) {
    if (row.primaryDeviceId && cells[row.primaryDeviceId] === undefined) cells[row.primaryDeviceId] = controlCell(row);
  }
  return cells;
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
  readonly fill: number;
  readonly value: string;
}

/**
 * The 机组 tiles: one per group that can start or stop as a whole. `view` must be grouped by unit
 * with every group expanded, so each group's rows are all there.
 */
export function presentUnitTiles(view: SiteControlViewModel | null, chillers: readonly ChillerLoad[]): readonly UnitTile[] {
  if (view === null || view.groupBy !== 'unit') return [];
  return view.groups
    .filter((group) => group.unitAction !== null)
    .map((group) => {
      const action = group.unitAction!;
      const running = group.rows.filter((row) => row.dotTone === 'running').length;
      const busy = group.rows.some((row) => row.primaryAction.kind === 'busy') || action.disabledReason === '顺控指令正在执行';
      const chiller = chillers.find((each) => group.rows.some((row) => row.primaryDeviceId === each.deviceId));
      const state: UnitTile['state'] = busy ? 'busy'
        : group.dotTone === 'locked' ? 'locked'
          : running > 0 ? 'running' : 'standby';
      const fill = state !== 'running' ? 0
        : chiller && chiller.fill > 0 ? chiller.fill
          : Math.round((running / Math.max(1, group.totalCount)) * 100);
      const value = state === 'busy' ? '执行中'
        : state === 'locked' ? '已锁定'
          : state === 'standby' ? '备用'
            : chiller && /%$/.test(chiller.value) ? chiller.value : `${running}/${group.totalCount}`;
      return { groupId: group.groupId, name: group.title, state, fill, value, action };
    });
}

/** Control rows whose device is not in the device list, so their switches still show somewhere. */
export function unlistedControlRows(
  cells: Readonly<Record<string, DeviceControlCell>>,
  view: SiteControlViewModel | null,
  listedDeviceIds: ReadonlySet<string>,
): readonly { readonly deviceId: string; readonly name: string; readonly detail: string; readonly control: DeviceControlCell }[] {
  if (view === null) return [];
  const rows: SiteControlRowView[] = view.layoutMode === 'solo' ? [...view.soloCards] : view.groups.flatMap((group) => group.rows);
  return rows
    .filter((row) => row.primaryDeviceId !== '' && !listedDeviceIds.has(row.primaryDeviceId) && cells[row.primaryDeviceId] !== undefined)
    .map((row) => ({ deviceId: row.primaryDeviceId, name: row.name, detail: row.subtitle, control: cells[row.primaryDeviceId] }));
}

/** Puts each device row's own switch and set-point chip on it. */
export function withControls<D extends { readonly deviceId: string }, G extends { readonly devices: readonly D[] }>(
  groups: readonly G[],
  cells: Readonly<Record<string, DeviceControlCell>>,
): readonly (Omit<G, 'devices'> & { readonly devices: readonly (D & { readonly control: DeviceControlCell | null })[] })[] {
  return groups.map((group) => ({
    ...group,
    devices: group.devices.map((device) => ({ ...device, control: cells[device.deviceId] ?? null })),
  }));
}
