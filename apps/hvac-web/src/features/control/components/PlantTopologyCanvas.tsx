import { Play, Square } from 'lucide-react';
import type { CSSProperties } from 'react';
import { EquipmentTile } from '@/components/hvac/equipment-symbol';
import { PipeRun } from '@/components/hvac/plant-flow-diagram';
import { Button } from '@/components/ui/button';
import { deviceStatus, LowConfidenceBadge, ReadingValue } from '@/features/operations/realtime/device-presentation';
import type { HydraulicSchematicModel } from '@/features/operations/realtime/hydraulic-schematic-model';
import type { PlantDevice, PlantReading } from '@/features/operations/realtime/plant-model';
import { formatDecimal } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import type { Command } from '../command-api';
import { STATUS_PRESENTATION } from '../command-presentation';
import {
  buildActionConfirmation,
  evaluateDeviceGates,
  evaluateUnitSequence,
  isSingleLoopCombined,
  orderHydraulicChain,
} from '../control-gates';
import { controlEquipmentKind, controlEquipmentStatus, deviceInlineReadings, unitActivePower, type ControlTarget, type PlantUnit } from '../control-model';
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

/** One header main drawn as a horizontal pipe with its two temperatures; the label stays readable foreground text. */
function HeaderPipe({
  label,
  active,
  readings,
}: {
  readonly label: string;
  readonly active: boolean;
  readonly readings: readonly { readonly label: string; readonly reading: PlantReading | null | undefined }[];
}) {
  return (
    <div aria-label={label} className="flex items-center gap-2.5 px-4">
      <span className="w-[72px] shrink-0 text-xs font-medium text-muted-foreground">{label}</span>
      <div className="min-w-6 flex-1"><PipeRun orientation="horizontal" active={active} /></div>
      <span className="shrink-0 text-xs text-muted-foreground">
        {readings.map((entry, index) => (
          <span key={entry.label}>
            {index > 0 ? ' · ' : null}
            {entry.label} <ReadingValue reading={entry.reading ?? null} className="font-mono text-foreground" />
          </span>
        ))}
      </span>
    </div>
  );
}

function TopologyDeviceNode({
  target,
  shared,
}: {
  readonly target: ControlTarget;
  readonly shared: CanvasSharedProps;
}) {
  const device = shared.devices.get(target.deviceId);
  const status = device ? deviceStatus(device) : null;
  const lock = shared.locks.get(target.assetId);
  const priorityLock = shared.priorityLocks.get(target.deviceId);
  const evalRes = evaluateDeviceGates({ ...shared, target, device, lock, priorityLock });
  const selected = shared.selectedAssetId === target.assetId;
  // One reading per row, as the approved mockup draws it: a unit column is ~180px wide, and the selected
  // device's card in the right column carries the rest.
  const readings = deviceInlineReadings(target, device, 1);
  const locked = Boolean(lock && lock.lockMode !== 'UNLOCKED');
  const equipment = controlEquipmentStatus(device, locked, Boolean(evalRes.openCommand));
  const stateText = equipment.state === 'fault'
    ? `◆ ${status?.label ?? '故障'}`
    : lock && lock.lockMode !== 'UNLOCKED'
      ? `▨ ${LOCK_PRESENTATION[lock.lockMode].label}`
      : status?.label ?? '暂无数据';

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
          'flex w-full items-start gap-2.5 rounded-lg border border-transparent px-2.5 py-2 text-left transition-colors duration-100 outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring-soft',
          selected && 'border-primary-line bg-primary-soft hover:bg-primary-soft',
        )}
      >
        <EquipmentTile kind={controlEquipmentKind(target.assetType)} status={equipment} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13px] leading-5 font-semibold text-foreground">{target.assetName}</span>
          <span className={cn('text-xs leading-[18px]', equipment.state === 'fault' ? 'font-semibold text-destructive-text' : 'text-muted-foreground')}>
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

function UnitColumn({
  unit,
  supplemental,
  shared,
}: {
  readonly unit: PlantUnit;
  readonly supplemental: readonly ControlTarget[];
  readonly shared: CanvasSharedProps;
}) {
  const chainTargets = orderHydraulicChain(unit, supplemental);
  const device = shared.devices.get(unit.chiller.deviceId);
  const chillerStatus = device ? deviceStatus(device) : null;
  const chillerLocked = shared.locks.has(unit.chiller.assetId);
  const power = unitActivePower(unit.powerMeterDeviceId ? shared.devices.get(unit.powerMeterDeviceId) : undefined);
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
  const pipeActive = device?.runState === 'RUNNING';

  return (
    <section
      aria-label={unit.chiller.assetName}
      style={chillerLocked ? UNIT_HATCH : undefined}
      className="flex min-w-0 flex-col rounded-lg border border-border p-2.5"
    >
      {/* Wraps instead of truncating the unit name when the meter reading does not fit beside it. */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-0.5 pb-2">
        <button
          type="button"
          onClick={() => shared.onSelectAsset(unit.chiller.assetId)}
          className="truncate rounded-sm text-sm font-semibold outline-none hover:text-primary focus-visible:ring-3 focus-visible:ring-ring-soft"
        >
          {unit.chiller.assetName}
        </button>
        <span className="shrink-0 text-xs text-muted-foreground">{chillerStatus?.label ?? '暂无数据'}</span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
          {power && power.numeric !== null ? (
            <span className="inline-flex items-baseline gap-1">
              电表 <span className="font-mono font-semibold text-foreground">{formatDecimal(power.numeric, 1)} kW</span>
              {power.lowConfidence ? <LowConfidenceBadge /> : null}
            </span>
          ) : '电表 暂无读数'}
        </span>
      </div>

      {openSeq ? (
        <button
          type="button"
          onClick={() => shared.onInspect(openSeq.commandId)}
          className="mb-2 rounded-md bg-warning-soft px-2 py-1 text-left text-xs leading-[18px] text-warning-text outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring-soft"
        >
          一键启停 · {STATUS_PRESENTATION[openSeq.status].label}
        </button>
      ) : null}

      <div className="relative flex flex-col gap-0.5">
        <div className="absolute top-5 bottom-5 left-[24px]"><PipeRun orientation="vertical" active={pipeActive} /></div>
        {chainTargets.map((target) => (
          <TopologyDeviceNode key={target.assetId} target={target} shared={shared} />
        ))}
      </div>

      <div className="mt-auto flex flex-col gap-2 border-t border-divider pt-2.5">
        <div className="flex items-baseline gap-1.5 px-0.5">
          <span className="flex-1 text-xs text-muted-foreground">冷冻水出水</span>
          <ReadingValue reading={leaving} className="font-mono text-[13px] font-semibold" />
        </div>
        {openSeq ? (
          <Button
            type="button"
            variant="outline"
            className="w-full border-destructive/40 text-destructive-text hover:bg-destructive-soft hover:text-destructive-text"
            disabled={!shared.canManage}
            title={shared.canManage ? '撤回这组未下发的指令，按顺序停机' : '当前账号没有停机的权限'}
            onClick={() => shared.onAbort(unit)}
          >
            中止…
          </Button>
        ) : sequence || startSeq || stopSeq ? (
          <>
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
          </>
        ) : null}
      </div>
    </section>
  );
}

/**
 * Default left-pane hydraulic view: the condenser main on top, one column per chiller unit in
 * water-flow order (tower → cooling pump → chiller → chilled pump), the chilled main underneath.
 */
export function PlantTopologyCanvas({ shared }: { readonly shared: CanvasSharedProps }) {
  const combinedSingle = isSingleLoopCombined(shared.units, shared.others);
  const visibleUnits = shared.units.filter((unit) => {
    if (shared.filterMode === 'all') return true;
    return unitHasAbnormality(unit, combinedSingle ? shared.others : [], shared);
  });
  const standaloneOthers = combinedSingle
    ? []
    : shared.others.filter((target) => {
        if (shared.filterMode === 'all') return true;
        return targetHasAbnormality(target, shared);
      });

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 py-3">
      <HeaderPipe
        label="冷却水总管"
        active={shared.hydraulic.coolingFlowActive}
        readings={[
          { label: '去塔', reading: shared.hydraulic.condenser.enteringTowerTemp },
          { label: '回', reading: shared.hydraulic.condenser.leavingTowerTemp },
        ]}
      />

      {visibleUnits.length === 0 && standaloneOthers.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-6 py-12 text-center">
          <p className="text-sm font-semibold">当前没有异常或锁定中的机组</p>
          <p className="text-xs text-muted-foreground">切换到「全部」查看所有受控设备</p>
        </div>
      ) : (
        // auto-fill keeps the empty tracks, so one or two units keep a unit's width instead of spanning the canvas.
        <div className="grid flex-1 grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-3 px-4">
          {visibleUnits.map((unit) => (
            <UnitColumn key={unit.chiller.assetId} unit={unit} supplemental={combinedSingle ? shared.others : []} shared={shared} />
          ))}
          {standaloneOthers.length > 0 ? (
            <section aria-label={shared.units.length > 0 ? '其他设备' : '设备'} className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border p-2.5">
              <h3 className="px-0.5 pb-2 text-sm font-semibold">{shared.units.length > 0 ? '其他设备' : '设备'}</h3>
              {standaloneOthers.map((target) => (
                <TopologyDeviceNode key={target.assetId} target={target} shared={shared} />
              ))}
            </section>
          ) : null}
        </div>
      )}

      <HeaderPipe
        label="冷冻水总管"
        active={shared.hydraulic.chilledFlowActive}
        readings={[
          { label: '供', reading: shared.hydraulic.chilled.supplyTemp },
          { label: '回', reading: shared.hydraulic.chilled.returnTemp },
        ]}
      />
    </div>
  );
}
