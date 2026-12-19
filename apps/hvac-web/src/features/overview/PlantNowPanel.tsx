import { useMemo } from 'react';
import { Panel, PanelHeader, PanelLink } from '@/blocks/panel';
import { DataFreshness } from '@/components/hvac/data-freshness';
import { EquipmentTile } from '@/components/hvac/equipment-symbol';
import { RangeBar } from '@/components/hvac/range-bar';
import { formatRangeLimits } from '@/components/hvac/range-bar-model';
import { InfoTip } from '@/components/info-tip';
import { Skeleton } from '@/components/ui/skeleton';
import { formatTelemetryUnit } from '@/domain/centralPlantTelemetry';
import { formatDecimal } from '@/lib/operator-format';
import { buildHydraulicSchematic } from '@/features/operations/realtime/hydraulic-schematic-model';
import { ReadingValue } from '@/features/operations/realtime/device-presentation';
import { flowGroup, type FlowGroup } from '@/features/operations/realtime/process-flow-model';
import { coolingUncertaintyText, copUncertaintyText, equipmentStatus, LOW_CONFIDENCE_LABEL, type PlantReading, type PlantView } from '@/features/operations/realtime/plant-model';

const NO_LOCKS: ReadonlySet<string> = new Set();

/** One equipment group on one line: its name, each machine as its tile, how many run; a fault or offline note under it. */
function GroupRow({ group }: { readonly group: FlowGroup }) {
  const note = group.note && group.note.tone !== 'neutral' ? group.note : null;
  return (
    <li className="grid grid-cols-[56px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0">
      <span className="truncate text-xs text-muted-foreground">{group.title}</span>
      <span className="flex flex-wrap gap-1.5" role="group" aria-label={`${group.title} ${group.running} 台运行，共 ${group.tiles.length} 台`}>
        {group.tiles.map((tile) => <EquipmentTile key={tile.deviceId} kind={group.kind} status={tile.status} title={tile.label} />)}
      </span>
      <span className="text-sm font-semibold tabular-nums">{group.running}<span className="font-normal text-subtle-foreground"> / {group.tiles.length}</span></span>
      {note ? (
        <span className={note.tone === 'fault' ? 'col-start-2 col-end-4 truncate text-xs font-medium text-destructive-text' : 'col-start-2 col-end-4 truncate text-xs text-muted-foreground'}>{note.text}</span>
      ) : null}
    </li>
  );
}

/** A loop reading against its registered normal range; without a range it is just the figure. */
function LoopReading({ label, reading }: { readonly label: string; readonly reading: PlantReading | null }) {
  const fresh = reading?.state === 'PRESENT' && (reading.current || reading.lowConfidence);
  const unitText = reading?.unit ? formatTelemetryUnit(reading.unit) : '';
  return (
    <div className="grid grid-cols-[68px_minmax(0,1fr)] items-center gap-3">
      <span className="truncate text-xs text-muted-foreground">{label}</span>
      {reading && fresh && reading.normal ? (
        <div className="flex min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1">
            <RangeBar value={reading.numeric} normal={reading.normal} unit={reading.unit} label={reading.label} showRange={false} />
          </div>
          <span className="shrink-0 font-mono text-micro text-subtle-foreground tabular-nums">
            {formatRangeLimits(reading.normal, (n) => formatDecimal(n, 1))}
            {unitText ? ` ${unitText}` : ''}
          </span>
        </div>
      ) : (
        <ReadingValue reading={reading} className="text-sm font-semibold" />
      )}
    </div>
  );
}

/** Today's totals so far, written beside the live figure they add up. */
export interface PlantToday {
  readonly cop: number | null;
  readonly electricityKWh: number | null;
  readonly coolingKWh: number | null;
}

/** A live reading's figure, or null when it is missing or too old to stand for "now". */
function liveFigure(reading: PlantReading | null): string | null {
  return reading?.state === 'PRESENT' && (reading.current || reading.lowConfidence) ? reading.display : null;
}

function missingFigure(reading: PlantReading | null): string {
  return reading?.state === 'PRESENT' ? '读数过期' : '没有读数';
}

interface PlantFigure {
  readonly label: string;
  readonly value: string | null;
  readonly unit?: string;
  readonly missingReason: string;
  /** Measurement uncertainty, behind an ⓘ so the row stays one line. */
  readonly uncertainty: string | null;
  readonly today: string | null;
}

/** One live plant figure on one line: what it is, its value now, and today's total so far on the right. */
function FigureRow({ figure }: { readonly figure: PlantFigure }) {
  return (
    <div className="grid grid-cols-[68px_auto_minmax(0,1fr)] items-baseline gap-x-3">
      <span className="truncate text-xs text-muted-foreground">{figure.label}</span>
      <span className="inline-flex items-baseline gap-1 text-metric-md font-semibold tabular-nums">
        {figure.value === null ? (
          <span className="text-sm font-normal text-muted-foreground">{figure.missingReason}</span>
        ) : (
          <>
            {figure.value}
            {figure.unit ? <span className="text-xs font-medium tracking-normal text-subtle-foreground">{figure.unit}</span> : null}
            {figure.uncertainty?.startsWith(LOW_CONFIDENCE_LABEL) ? <span className="text-xs font-medium tracking-normal text-warning-text">{LOW_CONFIDENCE_LABEL}</span> : null}
            {figure.uncertainty ? <InfoTip className="self-center">{figure.uncertainty}</InfoTip> : null}
          </>
        )}
      </span>
      <span className="truncate text-right text-xs text-muted-foreground" title={figure.today ?? undefined}>{figure.today}</span>
    </div>
  );
}

/** The plant this moment, small enough for the overview's right column: its efficiency and load, each equipment group, then the loop readings against their normal ranges. */
export function PlantNowPanel({ plant, registryState, today, siteId, timeZone }: {
  readonly plant: PlantView;
  readonly registryState: 'pending' | 'error' | 'success';
  readonly today: PlantToday | null;
  readonly siteId: string;
  readonly timeZone: string;
}) {
  const schematic = useMemo(() => buildHydraulicSchematic(plant), [plant]);
  const groups = useMemo(() => [
    flowGroup('冷水机组', 'chiller', schematic.chillers, NO_LOCKS),
    flowGroup('冷冻泵', 'chilled-water-pump', schematic.chilledPumps, NO_LOCKS),
    flowGroup('冷却泵', 'condenser-pump', schematic.coolingPumps, NO_LOCKS),
    flowGroup('冷却塔', 'cooling-tower', schematic.towers, NO_LOCKS),
  ].filter((group) => group.tiles.length > 0), [schematic]);
  const idle = registryState === 'success' && equipmentStatus(plant).running === 0;
  const figures: readonly PlantFigure[] = [
    {
      label: '能效 COP',
      value: plant.plantCop === null ? null : formatDecimal(plant.plantCop, 2),
      missingReason: idle ? '冷站没有在运行' : '功率或制冷量读数不全',
      uncertainty: copUncertaintyText(plant),
      today: today?.cop != null ? `今日综合 ${formatDecimal(today.cop, 2)}` : null,
    },
    {
      label: '用电功率',
      value: liveFigure(plant.totalPower),
      unit: plant.totalPower?.unit ?? 'kW',
      missingReason: missingFigure(plant.totalPower),
      uncertainty: null,
      today: today?.electricityKWh != null ? `今日用电 ${formatDecimal(today.electricityKWh, 1)} kWh` : null,
    },
    {
      label: '制冷量',
      value: liveFigure(plant.coolingCapacity),
      unit: plant.coolingCapacity?.unit ?? 'kW',
      missingReason: missingFigure(plant.coolingCapacity),
      uncertainty: coolingUncertaintyText(plant.coolingCapacity),
      today: today?.coolingKWh != null ? `今日供冷 ${formatDecimal(today.coolingKWh, 1)} kWh` : null,
    },
  ];
  const lowDeltaT = schematic.anomalies.some((item) => item.code === 'LOW_DELTA_T_HIGH_FLOW');

  return (
    <Panel role="region" aria-label="冷站此刻">
      <PanelHeader
        title="冷站此刻"
        caption={<DataFreshness observedAt={plant.latestSampleAt} refreshIntervalMs={30_000} timeZone={timeZone} />}
        action={<PanelLink to="/operations/realtime" search={{ site: siteId }}>实时运行</PanelLink>}
      />
      <div className="flex flex-col gap-4 p-4">
        <section aria-label="能效与负荷" className="flex flex-col gap-2.5 border-b border-divider pb-4">
          {figures.map((figure) => <FigureRow key={figure.label} figure={figure} />)}
        </section>
        {registryState === 'pending' ? <Skeleton className="h-36" /> : registryState === 'error' ? (
          <p className="text-xs text-muted-foreground">设备清单暂不可用</p>
        ) : groups.length > 0 ? (
          <section aria-label="主要设备">
            <ul className="flex flex-col divide-y divide-divider">
              {groups.map((group) => <GroupRow key={group.kind} group={group} />)}
            </ul>
          </section>
        ) : null}
        <section aria-label="水路读数" className="flex flex-col gap-2.5 border-t border-divider pt-4">
          <LoopReading label="冷冻水供水" reading={schematic.chilled.supplyTemp} />
          <LoopReading label="冷冻水回水" reading={schematic.chilled.returnTemp} />
          <LoopReading label="供回温差" reading={schematic.chilled.deltaT} />
          {schematic.hasCondenserLoop ? <LoopReading label="冷却塔出水" reading={schematic.condenser.leavingTowerTemp} /> : null}
          {lowDeltaT ? <p className="text-xs font-medium text-warning-text">大流量小温差：流量大但温差小，水泵耗电增加</p> : null}
        </section>
      </div>
    </Panel>
  );
}
