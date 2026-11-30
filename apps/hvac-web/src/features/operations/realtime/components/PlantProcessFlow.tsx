import { memo, useMemo, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Panel, PanelHeader, PanelLink } from '@/blocks/panel';
import { EquipmentTile } from '@/components/hvac/equipment-symbol';
import { EQUIPMENT_STATE_LABELS, type EquipmentState } from '@/components/hvac/equipment-symbol-model';
import { cn } from '@/lib/utils';
import { LowConfidenceBadge } from '../device-presentation';
import type { HydraulicNodeView, HydraulicSchematicModel } from '../hydraulic-schematic-model';
import type { PlantReading } from '../plant-model';
import { flowGroup, type FlowGroup } from '../process-flow-model';

// The plant as an operator pictures it: the condenser loop on the left, the chilled-water loop on the right,
// the chillers between them. Pipes carry their temperatures and flows; equipment shows as small grouped tiles
// that open the device inspector. Nothing here sends a command.

const LEGEND: readonly EquipmentState[] = ['running', 'stopped', 'fault', 'locked'];

// Grid columns: tower | condenser loop | chillers | chilled loop | terminals. The loop outlines are drawn
// from the column centres, so the column widths below and the inset classes on the loops go together.
const LAYOUT = {
  withCondenser: {
    grid: 'grid-cols-[120px_minmax(120px,1fr)_184px_minmax(120px,1fr)_168px]',
    chiller: 'col-start-3',
    chilledMid: 'col-start-4',
    load: 'col-start-5',
    chilledLoop: 'col-start-3 col-end-6',
  },
  chilledOnly: {
    grid: 'grid-cols-[184px_minmax(120px,1fr)_168px]',
    chiller: 'col-start-1',
    chilledMid: 'col-start-2',
    load: 'col-start-3',
    chilledLoop: 'col-start-1 col-end-4',
  },
} as const;

function FlowReading({ label, reading, extra, align = 'start', size = 'md' }: {
  readonly label: string;
  readonly reading: PlantReading | null;
  readonly extra?: ReactNode;
  readonly align?: 'start' | 'center' | 'end';
  readonly size?: 'md' | 'lg';
}) {
  const present = reading && reading.state === 'PRESENT' ? reading : null;
  const stale = present ? !present.current && !present.lowConfidence : false;
  return (
    <div className={cn('flex flex-col whitespace-nowrap', align === 'center' && 'items-center text-center', align === 'end' && 'items-end text-right')}>
      <span className="text-micro font-medium text-subtle-foreground">{label}</span>
      <span
        className={cn('font-semibold tabular-nums', size === 'lg' ? 'text-metric-lg' : 'text-metric-md', present && !stale ? 'text-foreground' : 'text-muted-foreground')}
        title={stale ? '读数过期或不可靠' : undefined}
      >
        {present ? present.display : '—'}
        {present?.unit ? <span className="ml-0.5 text-micro font-medium tracking-normal text-subtle-foreground">{present.unit}</span> : null}
        {present?.lowConfidence ? <LowConfidenceBadge /> : null}
      </span>
      {stale ? <span className="text-micro font-medium text-warning-text">读数过期</span> : null}
      {extra}
    </div>
  );
}

function GroupNode({ group, columns, selectedDeviceId, onInspect }: {
  readonly group: FlowGroup;
  readonly columns: 2 | 4;
  readonly selectedDeviceId?: string;
  readonly onInspect: (deviceId: string) => void;
}) {
  const total = group.tiles.length;
  return (
    <div
      role="group"
      aria-label={`${group.title}，${total} 台中 ${group.running} 台运行`}
      className={cn('relative z-10 flex flex-col gap-2 rounded-2xl bg-card p-3 shadow-xs ring-1 ring-border', columns === 4 ? 'w-46' : 'w-30')}
    >
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-semibold">{group.title}</span>
        {total > 0 ? <span className="font-mono text-micro text-subtle-foreground">{group.running}/{total}</span> : null}
      </span>
      {total === 0 ? (
        <span className="text-micro text-muted-foreground">未登记设备</span>
      ) : (
        <span className={cn('grid', columns === 4 ? 'grid-cols-4 gap-1' : 'grid-cols-2 gap-1.5')}>
          {group.tiles.map((tile) => (
            <button
              key={tile.deviceId}
              type="button"
              aria-label={tile.label}
              title={tile.label}
              aria-pressed={selectedDeviceId === tile.deviceId}
              onClick={() => onInspect(tile.deviceId)}
              className={cn(
                'flex size-9 cursor-pointer items-center justify-center rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring-soft',
                selectedDeviceId === tile.deviceId && 'ring-2 ring-primary',
              )}
            >
              <EquipmentTile kind={group.kind} status={tile.status} />
            </button>
          ))}
        </span>
      )}
      {group.note ? (
        <span className={cn(
          'truncate text-micro font-medium',
          group.note.tone === 'fault' ? 'text-destructive-text' : group.note.tone === 'muted' ? 'text-muted-foreground' : 'text-secondary-foreground',
        )}
        >
          {group.note.text}
        </span>
      ) : null}
    </div>
  );
}

function TerminalNode({ zones, indoor, selectedDeviceId, onInspect }: {
  readonly zones: readonly HydraulicNodeView[];
  readonly indoor: PlantReading | null;
  readonly selectedDeviceId?: string;
  readonly onInspect: (deviceId: string) => void;
}) {
  const shown = zones.slice(0, 3);
  return (
    <div role="group" aria-label="末端" className="relative z-10 flex w-40 flex-col gap-1.5 rounded-2xl bg-card p-3 shadow-xs ring-1 ring-border">
      <span className="text-xs font-semibold">末端</span>
      {shown.length === 0 ? (
        <span className="flex items-baseline justify-between gap-2 text-micro text-muted-foreground">
          室内
          <span className="font-mono text-secondary-foreground">{indoor?.state === 'PRESENT' ? `${indoor.display} ${indoor.unit ?? ''}` : '—'}</span>
        </span>
      ) : shown.map((node) => (
        <button
          key={node.device.unitId}
          type="button"
          onClick={() => onInspect(node.device.deviceId)}
          aria-pressed={selectedDeviceId === node.device.deviceId}
          className={cn(
            'flex cursor-pointer flex-col items-stretch gap-0.5 rounded-md px-1 py-0.5 text-left text-micro outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring-soft',
            selectedDeviceId === node.device.deviceId && 'bg-accent',
          )}
        >
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-muted-foreground" title={node.device.name}>{node.device.name}</span>
            <span className="shrink-0 font-mono text-foreground">{node.primaryReading?.state === 'PRESENT' ? `${node.primaryReading.display} ${node.primaryReading.unit ?? ''}` : '—'}</span>
          </span>
          {node.secondaryReading?.state === 'PRESENT' ? (
            <span className="flex items-baseline justify-between gap-2">
              <span className="truncate text-subtle-foreground">{node.secondaryReading.label}</span>
              <span className="shrink-0 font-mono text-foreground">{node.secondaryReading.display} {node.secondaryReading.unit ?? ''}</span>
            </span>
          ) : null}
        </button>
      ))}
      {zones.length > shown.length ? <span className="text-micro text-subtle-foreground">另有 {zones.length - shown.length} 个</span> : null}
    </div>
  );
}

/** A loop outline: a soft pipe band with a fine line on its centre; a stopped loop draws its line dashed. */
function LoopPipe({ placement, outer, inner, active }: { readonly placement: string; readonly outer: string; readonly inner: string; readonly active: boolean }) {
  return (
    <div className={cn('pointer-events-none relative row-start-2 row-end-5', placement)} aria-hidden="true">
      <div className={cn('absolute rounded-3xl border-8 border-secondary', outer)} />
      <div className={cn('absolute rounded-3xl border-2', active ? 'border-chart-inactive' : 'border-dashed border-chart-inactive', inner)} />
    </div>
  );
}

function FlowArrow({ direction, placement }: { readonly direction: 'left' | 'right'; readonly placement: string }) {
  const Icon = direction === 'left' ? ChevronLeft : ChevronRight;
  return (
    <span className={cn('z-10 flex size-5 items-center justify-center self-center rounded-full bg-card text-foreground', placement)} aria-hidden="true">
      <Icon className="size-4" strokeWidth={2.25} />
    </span>
  );
}

export const PlantProcessFlow = memo(function PlantProcessFlow({ schematic, lockedAssetIds, siteId, selectedDeviceId, onInspect }: {
  readonly schematic: HydraulicSchematicModel;
  readonly lockedAssetIds: ReadonlySet<string>;
  readonly siteId: string;
  readonly selectedDeviceId?: string;
  readonly onInspect: (deviceId: string) => void;
}) {
  const groups = useMemo(() => ({
    towers: flowGroup('冷却塔', 'cooling-tower', schematic.towers, lockedAssetIds),
    coolingPumps: flowGroup('冷却泵', 'condenser-pump', schematic.coolingPumps, lockedAssetIds),
    chillers: flowGroup('冷水机组', 'chiller', schematic.chillers, lockedAssetIds),
    chilledPumps: flowGroup('冷冻泵', 'chilled-water-pump', schematic.chilledPumps, lockedAssetIds),
  }), [lockedAssetIds, schematic]);
  const layout = schematic.hasCondenserLoop ? LAYOUT.withCondenser : LAYOUT.chilledOnly;
  const lowDeltaT = schematic.anomalies.some((item) => item.code === 'LOW_DELTA_T_HIGH_FLOW');
  const { chilled, condenser } = schematic;

  return (
    <Panel role="region" aria-label="冷站流程">
      <PanelHeader
        title="冷站流程"
        caption="点设备看详情"
        action={(
          <div className="flex items-center gap-4">
            <ul className="hidden items-center gap-3 text-micro font-medium text-subtle-foreground @4xl/main:flex" aria-label="图例">
              {LEGEND.map((state) => (
                <li key={state} className="flex items-center gap-1.5">
                  <span className={cn(
                    'size-2.5 rounded-sm',
                    state === 'running' && 'bg-foreground',
                    state === 'stopped' && 'border border-dashed border-input-hover',
                    state === 'fault' && 'border border-destructive bg-destructive-soft',
                    state === 'locked' && 'border border-input-hover bg-muted',
                  )}
                  />
                  {EQUIPMENT_STATE_LABELS[state]}
                </li>
              ))}
            </ul>
            <PanelLink to="/operations/trends" search={{ site: siteId, preset: 'pump-hydraulics' }}>水力趋势</PanelLink>
          </div>
        )}
      />
      <div className="overflow-x-auto">
        <div
          className={cn('relative grid min-w-[744px] grid-rows-[48px_24px_minmax(184px,auto)_24px_76px] px-4 pt-3 pb-4', layout.grid)}
          style={{ backgroundImage: 'radial-gradient(var(--border) 1px, transparent 1.2px)', backgroundSize: '16px 16px', backgroundPosition: '8px 8px' }}
        >
          {schematic.hasCondenserLoop ? (
            <>
              <LoopPipe
                placement="col-start-1 col-end-4"
                outer="top-2 right-[128px] bottom-2 left-[56px]"
                inner="top-[11px] right-[131px] bottom-[11px] left-[59px]"
                active={schematic.coolingFlowActive}
              />
              <span className="col-start-1 row-start-1 self-start text-micro font-medium text-subtle-foreground">冷却水</span>
              <div className="col-start-2 row-start-1 self-end justify-self-center pb-1"><FlowReading label="进塔" reading={condenser.enteringTowerTemp} align="center" /></div>
              <FlowArrow direction="left" placement="col-start-2 row-start-2 justify-self-center" />
              <div className="col-start-1 row-start-3 self-center justify-self-center"><GroupNode group={groups.towers} columns={2} selectedDeviceId={selectedDeviceId} onInspect={onInspect} /></div>
              <div className="col-start-2 row-start-3 self-start justify-self-center pt-5">
                <FlowReading label="与湿球差" reading={condenser.approachTemp} align="center" size="lg" />
              </div>
              <FlowArrow direction="right" placement="col-start-1 row-start-4 justify-self-end" />
              <div className="relative col-start-2 row-start-4">
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"><GroupNode group={groups.coolingPumps} columns={2} selectedDeviceId={selectedDeviceId} onInspect={onInspect} /></div>
              </div>
              <div className="col-start-1 row-start-5 self-start pt-2">
                <FlowReading
                  label="出塔"
                  reading={condenser.leavingTowerTemp}
                  extra={condenser.flowRate?.state === 'PRESENT' ? <span className="font-mono text-micro text-subtle-foreground">{condenser.flowRate.display} {condenser.flowRate.unit ?? ''}</span> : null}
                />
              </div>
            </>
          ) : null}

          <LoopPipe
            placement={layout.chilledLoop}
            outer="top-2 right-[80px] bottom-2 left-[128px]"
            inner="top-[11px] right-[83px] bottom-[11px] left-[131px]"
            active={schematic.chilledFlowActive}
          />
          <span className={cn('row-start-1 self-start justify-self-end text-micro font-medium text-subtle-foreground', layout.load)}>冷冻水</span>
          <div className={cn('row-start-1 self-end justify-self-center pb-1', layout.chilledMid)}><FlowReading label="供水" reading={chilled.supplyTemp} align="center" /></div>
          <FlowArrow direction="right" placement={cn('row-start-2 justify-self-center', layout.chilledMid)} />
          <div className={cn('row-start-3 self-center justify-self-center', layout.chiller)}><GroupNode group={groups.chillers} columns={4} selectedDeviceId={selectedDeviceId} onInspect={onInspect} /></div>
          <div className={cn('row-start-3 self-start justify-self-center pt-5', layout.chilledMid)}>
            <FlowReading
              label="供回温差"
              reading={chilled.deltaT}
              align="center"
              size="lg"
              extra={(
                <>
                  {lowDeltaT ? <span className="text-micro font-medium text-warning-text">大流量小温差</span> : null}
                  {chilled.differentialPressure?.state === 'PRESENT' ? <span className="font-mono text-micro text-subtle-foreground">压差 {chilled.differentialPressure.display} {chilled.differentialPressure.unit ?? ''}</span> : null}
                </>
              )}
            />
          </div>
          <div className={cn('row-start-3 self-center justify-self-center', layout.load)}>
            <TerminalNode zones={schematic.zones} indoor={schematic.ambient.indoorTemp} selectedDeviceId={selectedDeviceId} onInspect={onInspect} />
          </div>
          <div className={cn('relative row-start-4', layout.chilledMid)}>
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"><GroupNode group={groups.chilledPumps} columns={2} selectedDeviceId={selectedDeviceId} onInspect={onInspect} /></div>
          </div>
          <FlowArrow direction="left" placement={cn('row-start-4 justify-self-start', layout.load)} />
          <div className={cn('row-start-5 self-start justify-self-end pt-2', layout.load)}>
            <FlowReading
              label="回水"
              reading={chilled.returnTemp}
              align="end"
              extra={chilled.flowRate?.state === 'PRESENT' ? <span className="font-mono text-micro text-subtle-foreground">{chilled.flowRate.display} {chilled.flowRate.unit ?? ''}</span> : null}
            />
          </div>
        </div>
      </div>
    </Panel>
  );
});
