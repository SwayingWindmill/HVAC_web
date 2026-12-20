import { Link } from '@tanstack/react-router';
import { TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import type { SiteAutoControlLeaseState } from '@/api/generated/platformGateway.gen';
import { StatusBadge } from '@/components/status-badge';
import { ReadingValue } from '@/features/operations/realtime/device-presentation';
import type { HydraulicSchematicModel } from '@/features/operations/realtime/hydraulic-schematic-model';
import type { PlantDevice, PlantView } from '@/features/operations/realtime/plant-model';
import { formatCompactTime, formatDecimal } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { resolveUnitPower, type PlantUnit } from '../control-model';
import {
  controlActorLabel,
  MODE_ORDER,
  MODE_PRESENTATION,
  type SiteControlMode,
  type SiteControlState,
} from '../control-state';
import { ModeGlyph } from './ControlBoundary';

const MODE_TONE: Readonly<Record<SiteControlMode, string>> = {
  REMOTE_AUTO: '',
  MANUAL_OVERRIDE: 'bg-warning-soft',
  SAFE_SHUTDOWN_EXIT: 'bg-destructive-soft',
};

function unitKw(unit: PlantUnit, devices: ReadonlyMap<string, PlantDevice>): number | null {
  return resolveUnitPower(unit, devices)?.kw ?? null;
}

function Kpi({ label, value, unit, footnote }: {
  readonly label: string;
  readonly value: ReactNode;
  readonly unit?: string;
  readonly footnote: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 px-4 py-3.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <div className="flex items-baseline gap-1">
        <span className="font-mono text-2xl leading-[29px] font-semibold tracking-[-0.03em] tabular-nums">{value}</span>
        {unit ? <span className="text-xs font-medium text-subtle-foreground">{unit}</span> : null}
      </div>
      <span className="text-[11px] leading-4 font-medium text-pretty text-subtle-foreground">{footnote}</span>
    </div>
  );
}

/**
 * The control-mode card at the top of `/operations/control`: who holds control and the switch on
 * the left, then the four readings an operator checks before touching anything.
 */
export function ControlCockpitStrip({
  state,
  units,
  devices,
  plant,
  hydraulic,
  lockCount,
  pendingCount,
  myId,
  timeZone,
  canManage,
  autoControlLease,
  onPickMode,
}: {
  readonly state: SiteControlState;
  readonly units: readonly PlantUnit[];
  readonly devices: ReadonlyMap<string, PlantDevice>;
  readonly plant: PlantView;
  readonly hydraulic: HydraulicSchematicModel;
  readonly lockCount: number;
  readonly pendingCount: number;
  readonly myId: string;
  readonly timeZone: string;
  readonly canManage: boolean;
  readonly autoControlLease?: SiteAutoControlLeaseState;
  readonly onPickMode: (mode: SiteControlMode) => void;
}) {
  const presentation = MODE_PRESENTATION[state.controlMode];
  const runningUnits = units.filter((unit) => devices.get(unit.chiller.deviceId)?.runState === 'RUNNING').length;
  const unitPowers = units
    .map((unit) => ({ id: unit.chiller.assetId, name: unit.chiller.assetName, kw: unitKw(unit, devices) }))
    .filter((entry): entry is { id: string; name: string; kw: number } => entry.kw !== null);
  const lease = autoControlLease?.confirmationMode === 'AUTO_WITH_LEASE' ? autoControlLease.activeLease : null;
  const actor = controlActorLabel(state, myId);

  return (
    <section aria-label="控制方式" className="overflow-hidden rounded-[10px] border border-border bg-card shadow-xs">
      <div className="grid grid-cols-1 divide-y divide-divider @4xl/main:grid-cols-[minmax(300px,336px)_repeat(4,minmax(0,1fr))] @4xl/main:divide-x @4xl/main:divide-y-0">
        <div className={cn('flex min-w-0 flex-col gap-2 px-4 py-3.5', MODE_TONE[state.controlMode])}>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="inline-flex items-center gap-1.5 text-base leading-[22px] font-semibold whitespace-nowrap">
              <ModeGlyph mode={state.controlMode} className="text-xs" />
              {presentation.label}
            </span>
            {state.updatedAt ? (
              <span className="min-w-0 truncate text-xs text-muted-foreground" title={`设定 ${actor}`}>
                设定 <span className="font-medium text-foreground">{actor}</span>{' '}
                <span className="font-mono">{formatCompactTime(state.updatedAt, timeZone)}</span>
              </span>
            ) : null}
          </div>

          <div role="group" aria-label="切换控制方式" className="inline-flex w-fit items-center gap-0.5 rounded-lg border border-border bg-muted p-0.5">
            {MODE_ORDER.map((mode) => {
              const current = mode === state.controlMode;
              return (
                <span key={mode} className="inline-flex items-center">
                  {mode === 'SAFE_SHUTDOWN_EXIT' ? <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" /> : null}
                  <button
                    type="button"
                    aria-pressed={current}
                    disabled={!current && !canManage}
                    title={!current && !canManage ? '当前账号没有切换控制方式的权限' : undefined}
                    onClick={() => { if (!current) onPickMode(mode); }}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-md border border-transparent px-3 text-[13px] font-medium whitespace-nowrap text-muted-foreground transition-colors duration-100 outline-none hover:text-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring-soft disabled:cursor-not-allowed disabled:opacity-50',
                      current && 'border-border bg-card text-foreground shadow-xs',
                    )}
                  >
                    <ModeGlyph mode={mode} />
                    {MODE_PRESENTATION[mode].short}
                  </button>
                </span>
              );
            })}
          </div>

          {state.reason || lease ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              {state.reason ? (
                <span className="truncate text-muted-foreground" title={state.reason}>原因：{state.reason}</span>
              ) : null}
              {lease && autoControlLease ? (
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <StatusBadge tone="info" label="自动控制授权生效中" />
                  <span className="font-mono text-[11px] text-secondary-foreground">至 {formatCompactTime(lease.expiresAt, timeZone)}</span>
                  <Link
                    to="/settings/rules"
                    search={{ site: autoControlLease.siteId, section: 'optimization' }}
                    className="rounded-sm font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring-soft"
                  >
                    管理自动授权 ›
                  </Link>
                </span>
              ) : null}
            </div>
          ) : null}
        </div>

        <Kpi
          label="在运机组"
          value={units.length > 0 ? `${runningUnits} / ${units.length}` : `${plant.onlineCount} / ${plant.devices.length}`}
          unit={units.length > 0 ? '组' : '台在线'}
          footnote={(
            <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="whitespace-nowrap">锁定设备 {lockCount} 台</span>
              <span className="whitespace-nowrap">待处理指令 {pendingCount} 条</span>
            </span>
          )}
        />
        <Kpi
          label="冷站总功率"
          value={<ReadingValue reading={plant.totalPower} />}
          footnote={unitPowers.length > 0 ? (
            <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              {unitPowers.map((entry) => (
                <span key={entry.id} className="whitespace-nowrap">
                  {entry.name} {formatDecimal(entry.kw, 1)}
                </span>
              ))}
            </span>
          ) : '暂无分机组电表读数'}
        />
        <Kpi
          label="冷冻水供水"
          value={<ReadingValue reading={hydraulic.chilled.supplyTemp} />}
          footnote={(
            <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="whitespace-nowrap">回水 <ReadingValue reading={hydraulic.chilled.returnTemp} className="font-mono" /></span>
              {hydraulic.chilled.deltaT?.state === 'PRESENT' ? (
                <span className="whitespace-nowrap">温差 <ReadingValue reading={hydraulic.chilled.deltaT} className="font-mono" /></span>
              ) : null}
            </span>
          )}
        />
        <Kpi
          label="冷却水供水"
          value={<ReadingValue reading={hydraulic.condenser.leavingTowerTemp} />}
          footnote={<span className="whitespace-nowrap">回水 <ReadingValue reading={hydraulic.condenser.enteringTowerTemp} className="font-mono" /></span>}
        />
      </div>

      {state.activeMaintenanceWindow ? (
        <div className="flex items-center gap-1.5 border-t border-warning/35 bg-warning-soft px-4 py-2 text-xs font-medium text-warning-text">
          <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
          检修窗口「{state.activeMaintenanceWindow.title}」{state.activeMaintenanceWindow.startDate} 至{' '}
          {state.activeMaintenanceWindow.endDate}，只能停机和复位
        </div>
      ) : null}
    </section>
  );
}
