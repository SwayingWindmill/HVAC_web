import { Play, Square } from 'lucide-react';
import { useMemo, type CSSProperties } from 'react';
import { EquipmentTile } from '@/components/hvac/equipment-symbol';
import type { EquipmentKind } from '@/components/hvac/equipment-symbol-model';
import { Button } from '@/components/ui/button';
import { PlantFlowCanvas, type PlantFlowOverlay } from '@/features/operations/realtime/components/PlantProcessFlow';
import { deviceStatus, LowConfidenceBadge, ReadingValue } from '@/features/operations/realtime/device-presentation';
import type { HydraulicSchematicModel } from '@/features/operations/realtime/hydraulic-schematic-model';
import type { PlantDevice } from '@/features/operations/realtime/plant-model';
import { collectDrawnNodeIds, plantEquipmentStatus, resolveTargetForTile, type FlowTile } from '@/features/operations/realtime/process-flow-model';
import { formatDecimal } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import type { Command } from '../command-api';
import { STATUS_PRESENTATION } from '../command-presentation';
import {
  buildActionConfirmation,
  evaluateDeviceGates,
  evaluateUnitSequence,
  isSingleLoopCombined,
} from '../control-gates';
import { controlEquipmentKind, deviceInlineReadings, resolveUnitPower, type ControlTarget, type PlantUnit } from '../control-model';
import {
  DEVICE_PRIORITY_TIER_LABEL,
  formatLockRemaining,
  LOCK_PRESENTATION,
  MAINTENANCE_BLOCKED,
  type ActiveMaintenanceWindow,
  type AssetControlLockState,
  type DevicePriorityLockState,
  type SiteControlMode,
} from '../control-state';
import type { PendingCommand } from './CommandConfirmation';

export interface CanvasSharedProps {
  readonly units: readonly PlantUnit[];
  readonly others: readonly ControlTarget[];
  readonly targets: readonly ControlTarget[];
  readonly devices: ReadonlyMap<string, PlantDevice>;
  readonly hydraulic: HydraulicSchematicModel;
  readonly mode: SiteControlMode;
  readonly maintenance: ActiveMaintenanceWindow | null;
  readonly locks: ReadonlyMap<string, AssetControlLockState>;
  readonly priorityLocks: ReadonlyMap<string, DevicePriorityLockState>;
  readonly commands: readonly Command[];
  readonly runStateByDeviceCode: ReadonlyMap<string, string>;
  readonly nameByDeviceCode: ReadonlyMap<string, string>;
  readonly deviceIdByCode: ReadonlyMap<string, string>;
  readonly myId: string;
  readonly timeZone: string;
  readonly nowMs: number;
  readonly canManage: boolean;
  readonly selectedAssetId: string | null;
  readonly filterMode: 'all' | 'abnormal';
  readonly onSelectAsset: (assetId: string) => void;
  readonly onCommand: (pending: PendingCommand) => void;
  readonly onAbort: (unit: PlantUnit) => void;
  readonly onInspect: (commandId: string) => void;
}

type GateSharedContext = Pick<
  CanvasSharedProps,
  | 'devices'
  | 'mode'
  | 'maintenance'
  | 'locks'
  | 'priorityLocks'
  | 'commands'
  | 'targets'
  | 'runStateByDeviceCode'
  | 'nameByDeviceCode'
  | 'deviceIdByCode'
  | 'myId'
  | 'timeZone'
  | 'nowMs'
>;

function targetHasAbnormality(
  target: ControlTarget,
  shared: GateSharedContext,
): boolean {
  const device = shared.devices.get(target.deviceId);
  if (device && (device.connection === 'OFFLINE' || device.runState === 'FAULT')) return true;
  const lock = shared.locks.get(target.assetId);
  const priorityLock = shared.priorityLocks.get(target.deviceId);
  if (lock || priorityLock) return true;
  const evalRes = evaluateDeviceGates({ ...shared, target, device, lock, priorityLock });
  return Boolean(evalRes.openCommand || evalRes.blockedInterlocks.length > 0);
}

export function unitHasAbnormality(
  unit: PlantUnit,
  supplementalTargets: readonly ControlTarget[],
  shared: GateSharedContext,
): boolean {
  const everyone = [unit.chiller, ...unit.members, ...supplementalTargets];
  return everyone.some((target) => targetHasAbnormality(target, shared));
}

const UNIT_HATCH: CSSProperties = {
  backgroundImage: 'repeating-linear-gradient(135deg, transparent 0 8px, var(--divider) 8px 9px)',
};

/**
 * The control layer over one machine on the shared plant canvas: selecting it opens the faceplate, and the card
 * carries what the operator needs before touching it (its lead reading, a command in flight, a lock, an interlock).
 * The symbol state is the canvas's own, so it matches 实时运行 for the same device at the same moment.
 */
function ControlDeviceNode({
  target,
  kind,
  status,
  shared,
}: {
  readonly target: ControlTarget;
  readonly kind: EquipmentKind;
  readonly status: FlowTile['status'];
  readonly shared: CanvasSharedProps;
}) {
  const device = shared.devices.get(target.deviceId);
  const statusLabel = device ? deviceStatus(device).label : null;
  const lock = shared.locks.get(target.assetId);
  const priorityLock = shared.priorityLocks.get(target.deviceId);
  const evalRes = evaluateDeviceGates({ ...shared, target, device, lock, priorityLock });
  const selected = shared.selectedAssetId === target.assetId;
  // One reading per card: the selected device's faceplate on the right carries the rest.
  const readings = deviceInlineReadings(target, device, 1);
  const stateText = status.state === 'fault'
    ? `◆ ${statusLabel ?? '故障'}`
    : lock && lock.lockMode !== 'UNLOCKED'
      ? `▨ ${LOCK_PRESENTATION[lock.lockMode].label}`
      : statusLabel ?? '暂无数据';

  const note = evalRes.openCommand
    ? { text: `▲ ${STATUS_PRESENTATION[evalRes.openCommand.status].label}`, tone: 'text-warning-text font-medium' }
    : priorityLock
      ? { text: `${DEVICE_PRIORITY_TIER_LABEL[priorityLock.lockedPriority]} · ${formatLockRemaining(priorityLock.lockedUntil, shared.nowMs)}`, tone: 'text-muted-foreground' }
      : shared.mode === 'REMOTE_AUTO' && evalRes.interlockHintText
        ? { text: evalRes.interlockHintText, tone: 'text-warning-text' }
        : null;

  return (
    <div role="group" aria-label={target.assetName} className="relative min-w-0">
      <button
        type="button"
        aria-pressed={selected}
        onClick={() => shared.onSelectAsset(target.assetId)}
        className={cn(
          'flex w-full items-start gap-2.5 rounded-lg border border-transparent px-2 py-1.5 text-left transition-colors duration-100 outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring-soft',
          selected && 'border-primary-line bg-primary-soft hover:bg-primary-soft',
        )}
      >
        <EquipmentTile kind={kind} status={status} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13px] leading-5 font-semibold text-foreground">{target.assetName}</span>
          <span className={cn('text-xs leading-[18px]', status.state === 'fault' ? 'font-semibold text-destructive-text' : 'text-muted-foreground')}>
            {stateText}
          </span>
          {readings.length > 0 ? (
            <dl className="mt-0.5 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-xs">
              {readings.map(({ key, shortLabel, reading }) => (
                <div key={key} className="inline-flex items-baseline gap-1 whitespace-nowrap">
                  <dt className="text-subtle-foreground">{shortLabel}</dt>
                  <dd className="font-mono text-foreground">
                    <ReadingValue reading={reading} />
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
          {note ? <span className={cn('mt-0.5 text-xs leading-[18px]', note.tone)}>{note.text}</span> : null}
        </span>
      </button>
    </div>
  );
}

/** A machine the canvas draws that has no control point: shown for the picture, not selectable. */
function ReadOnlyDeviceNode({ tile, kind }: { readonly tile: FlowTile; readonly kind: EquipmentKind }) {
  return (
    <div className="flex min-w-0 items-start gap-2.5 px-2 py-1.5" title={`${tile.name}没有登记控制点`}>
      <EquipmentTile kind={kind} status={tile.status} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-semibold text-muted-foreground">{tile.name}</span>
        <span className="text-xs text-subtle-foreground">不可远程控制</span>
      </span>
    </div>
  );
}

/** One chiller unit's whole-unit controls: its meter, its one-click start or stop, and an abort while one runs. */
function UnitCard({ unit, shared }: { readonly unit: PlantUnit; readonly shared: CanvasSharedProps }) {
  const device = shared.devices.get(unit.chiller.deviceId);
  const chillerStatus = device ? deviceStatus(device) : null;
  const chillerLocked = shared.locks.has(unit.chiller.assetId);
  const power = resolveUnitPower(unit, shared.devices);
  const leaving = device?.reading('chiller.leaving_chilled_water_temperature') ?? null;
  const { startSeq, stopSeq, openSeq, why, running, stopped, startOrder, stopOrder } = evaluateUnitSequence({
    unit,
    device,
    mode: shared.mode,
    locks: shared.locks,
    priorityLocks: shared.priorityLocks,
    commands: shared.commands,
  });

  // One sequence action per unit: stop a running unit, start a stopped one.
  const sequence = running ? stopSeq : startSeq;
  const sequenceLabel = running ? '一键停机' : '一键启动';
  const sequenceWhy = why
    || (!running && !stopped ? '无法读取主机启停状态，不能整组启停' : '')
    || (!running && shared.maintenance ? MAINTENANCE_BLOCKED : '');

  return (
    <section
      aria-label={unit.chiller.assetName}
      style={chillerLocked ? UNIT_HATCH : undefined}
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-2.5"
    >
      {/* Wraps instead of truncating the unit name when the meter reading does not fit beside it. */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-0.5">
        <button
          type="button"
          onClick={() => shared.onSelectAsset(unit.chiller.assetId)}
          className="truncate rounded-sm text-sm font-semibold outline-none hover:text-primary focus-visible:ring-3 focus-visible:ring-ring-soft"
        >
          {unit.chiller.assetName}
        </button>
        <span className="shrink-0 text-xs text-muted-foreground">{chillerStatus?.label ?? '暂无数据'}</span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
          {power ? (
            <span className="inline-flex items-baseline gap-1">
              {power.source === 'meter' ? '电表' : '功率'}{' '}
              <span className="font-mono font-semibold text-foreground">{formatDecimal(power.kw, 1)} kW</span>
              {power.reading.lowConfidence ? <LowConfidenceBadge /> : null}
            </span>
          ) : '电表 暂无读数'}
        </span>
      </div>

      <div className="flex items-baseline gap-1.5 px-0.5">
        <span className="flex-1 text-xs text-muted-foreground">冷冻水出水</span>
        <ReadingValue reading={leaving} className="font-mono text-[13px] font-semibold" />
      </div>

      {openSeq ? (
        <button
          type="button"
          onClick={() => shared.onInspect(openSeq.commandId)}
          className="rounded-md bg-warning-soft px-2 py-1 text-left text-xs leading-[18px] text-warning-text outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring-soft"
        >
          一键启停 · {STATUS_PRESENTATION[openSeq.status].label}
        </button>
      ) : null}

      {openSeq ? (
        <Button
          type="button"
          variant="outline"
          className="mt-auto w-full border-destructive/40 text-destructive-text hover:bg-destructive-soft hover:text-destructive-text"
          disabled={!shared.canManage}
          title={shared.canManage ? '撤回这组未下发的指令，按顺序停机' : '当前账号没有停机的权限'}
          onClick={() => shared.onAbort(unit)}
        >
          中止…
        </Button>
      ) : sequence || startSeq || stopSeq ? (
        <div className="mt-auto flex flex-col gap-1">
          <Button
            type="button"
            variant="outline"
            className="w-full"
            disabled={!sequence || sequenceWhy !== ''}
            aria-describedby={sequenceWhy ? `${unit.chiller.assetId}-sequence-why` : undefined}
            onClick={() => {
              if (!sequence) return;
              shared.onCommand(
                buildActionConfirmation(
                  unit.chiller,
                  sequence,
                  null,
                  chillerStatus?.label ?? '暂无实时数据',
                  `${sequenceLabel} ${unit.chiller.assetName}？`,
                  running ? stopOrder : startOrder,
                ),
              );
            }}
          >
            {running ? <Square data-icon="inline-start" /> : <Play data-icon="inline-start" />}
            {sequenceLabel}
          </Button>
          {sequenceWhy ? (
            <span id={`${unit.chiller.assetId}-sequence-why`} className="px-0.5 text-xs leading-[18px] text-warning-text">
              {sequenceWhy}
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

const DRAWN_CATEGORIES = ['towers', 'coolingPumps', 'chillers', 'chilledPumps'] as const;

/**
 * Default left-pane view: the realtime page's plant canvas (the same loops, readings, symbols and states) with the
 * control layer on each machine, then one card per chiller unit for its whole-unit sequence, and any controlled
 * device the canvas does not draw (valves, terminals) under it.
 */
export function PlantTopologyCanvas({ shared }: { readonly shared: CanvasSharedProps }) {
  const combinedSingle = isSingleLoopCombined(shared.units, shared.others);
  const targetByDeviceId = useMemo(() => new Map(shared.targets.map((target) => [target.deviceId, target])), [shared.targets]);
  const targetByAssetId = useMemo(() => new Map(shared.targets.map((target) => [target.assetId, target])), [shared.targets]);
  const lockedAssetIds = useMemo(() => new Set(shared.locks.keys()), [shared.locks]);
  // Both are read off the same gate evaluation the faceplate uses, once per controlled device.
  const abnormalDeviceIds = new Set<string>();
  const abnormalAssetIds = new Set<string>();
  const commandingDeviceIds = new Set<string>();
  for (const target of shared.targets) {
    if (targetHasAbnormality(target, shared)) {
      abnormalDeviceIds.add(target.deviceId);
      abnormalAssetIds.add(target.assetId);
    }
    const gates = evaluateDeviceGates({
      ...shared,
      target,
      device: shared.devices.get(target.deviceId),
      lock: shared.locks.get(target.assetId),
      priorityLock: shared.priorityLocks.get(target.deviceId),
    });
    if (gates.openCommand) commandingDeviceIds.add(target.deviceId);
  }
  const drawnNodes = useMemo(
    () => DRAWN_CATEGORIES.flatMap((category) => shared.hydraulic[category]),
    [shared.hydraulic],
  );
  const { drawnDeviceIds, drawnAssetIds, drawnTileByDeviceId } = useMemo(() => {
    const ids = collectDrawnNodeIds(drawnNodes);
    const tileByDeviceId = new Map<string, Pick<FlowTile, 'deviceId' | 'assetId' | 'memberDeviceIds'>>();
    for (const { device } of drawnNodes) {
      const members = device.deviceIds && device.deviceIds.length > 0 ? device.deviceIds : [device.deviceId];
      const ref = { deviceId: device.deviceId, assetId: device.assetId, memberDeviceIds: members };
      tileByDeviceId.set(device.deviceId, ref);
      for (const id of members) {
        if (!tileByDeviceId.has(id)) tileByDeviceId.set(id, ref);
      }
    }
    return { ...ids, drawnTileByDeviceId: tileByDeviceId };
  }, [drawnNodes]);

  const resolveTargetForDeviceId = (deviceId: string): ControlTarget | undefined => {
    const tile = drawnTileByDeviceId.get(deviceId);
    if (tile) return resolveTargetForTile(tile, targetByDeviceId, targetByAssetId);
    const zone = shared.hydraulic.zones.find(
      (node) => node.device.deviceId === deviceId || node.device.deviceIds.includes(deviceId),
    );
    if (zone) {
      return resolveTargetForTile(
        { deviceId: zone.device.deviceId, assetId: zone.device.assetId, memberDeviceIds: zone.device.deviceIds },
        targetByDeviceId,
        targetByAssetId,
      );
    }
    return targetByDeviceId.get(deviceId);
  };

  const visibleUnits = shared.units.filter((unit) =>
    shared.filterMode === 'all' || unitHasAbnormality(unit, combinedSingle ? shared.others : [], shared));
  const undrawn = shared.targets.filter((target) => {
    const drawn = drawnDeviceIds.has(target.deviceId) || drawnAssetIds.has(target.assetId);
    return !drawn && (shared.filterMode === 'all' || abnormalDeviceIds.has(target.deviceId));
  });
  const selectedTarget = shared.targets.find((target) => target.assetId === shared.selectedAssetId);
  const selectedDrawnNode = selectedTarget
    ? drawnNodes.find((node) =>
      node.device.assetId === selectedTarget.assetId
      || node.device.deviceId === selectedTarget.deviceId
      || node.device.deviceIds.includes(selectedTarget.deviceId))
    : undefined;
  const selectedDeviceId = selectedDrawnNode?.device.deviceId ?? selectedTarget?.deviceId;

  const overlay: PlantFlowOverlay = {
    renderDevice: (tile, kind) => {
      const target = resolveTargetForTile(tile, targetByDeviceId, targetByAssetId);
      return target
        ? <ControlDeviceNode target={target} kind={kind} status={tile.status} shared={shared} />
        : <ReadOnlyDeviceNode tile={tile} kind={kind} />;
    },
    isVisible: shared.filterMode === 'all' ? undefined : (deviceId) => {
      const target = resolveTargetForDeviceId(deviceId);
      if (target) return abnormalDeviceIds.has(target.deviceId) || abnormalAssetIds.has(target.assetId);
      return abnormalDeviceIds.has(deviceId);
    },
  };
  const nothingAbnormal = shared.filterMode === 'abnormal' && abnormalDeviceIds.size === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {shared.hydraulic.hasTopology ? (
        <PlantFlowCanvas
          schematic={shared.hydraulic}
          lockedAssetIds={lockedAssetIds}
          commandingDeviceIds={commandingDeviceIds}
          selectedDeviceId={selectedDeviceId}
          onInspect={(deviceId) => {
            const target = resolveTargetForDeviceId(deviceId);
            if (target) shared.onSelectAsset(target.assetId);
          }}
          overlay={overlay}
        />
      ) : null}

      {nothingAbnormal ? (
        <div className="flex flex-col items-center justify-center gap-1.5 border-t border-divider px-6 py-8 text-center">
          <p className="text-sm font-semibold">当前没有异常或锁定中的机组</p>
          <p className="text-xs text-muted-foreground">切换到「全部机组」查看所有受控设备</p>
        </div>
      ) : visibleUnits.length > 0 || undrawn.length > 0 ? (
        // auto-fill keeps the empty tracks, so one or two units keep a card's width instead of spanning the panel.
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3 border-t border-divider px-4 py-3">
          {visibleUnits.map((unit) => <UnitCard key={unit.chiller.assetId} unit={unit} shared={shared} />)}
          {undrawn.length > 0 ? (
            <section aria-label={shared.hydraulic.hasTopology ? '其他设备' : '设备'} className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border p-2.5">
              <h3 className="px-0.5 pb-1 text-sm font-semibold">{shared.hydraulic.hasTopology ? '其他设备' : '设备'}</h3>
              {undrawn.map((target) => {
                const device = shared.devices.get(target.deviceId);
                const status = plantEquipmentStatus(device, shared.locks.has(target.assetId), commandingDeviceIds.has(target.deviceId));
                return <ControlDeviceNode key={target.assetId} target={target} kind={controlEquipmentKind(target.assetType)} status={status} shared={shared} />;
              })}
            </section>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
