import { memo, useMemo, type ReactNode } from 'react';
import { Panel, PanelHeader, PanelLink } from '@/blocks/panel';
import { EquipmentStateLegend, EquipmentTile } from '@/components/hvac/equipment-symbol';
import { PipeReading, PlantFlowNode, PlantLoopDiagram } from '@/components/hvac/plant-flow-diagram';
import { RangeBar } from '@/components/hvac/range-bar';
import { cn } from '@/lib/utils';
import { ReadingMetric } from '../device-presentation';
import type { HydraulicNodeView, HydraulicSchematicModel } from '../hydraulic-schematic-model';
import type { PlantReading } from '../plant-model';
import { flowGroup, type FlowGroup } from '../process-flow-model';

// The plant as an operator pictures it: the condenser loop on the left, the chilled-water loop on the right,
// the chillers between them. Pipes carry their temperatures and flows; equipment shows as small grouped tiles
// that open the device inspector. Nothing here sends a command.

function FlowReading({ label, reading, extra, align = 'start', size = 'md' }: {
  readonly label: string;
  readonly reading: PlantReading | null;
  readonly extra?: ReactNode;
  readonly align?: 'start' | 'center' | 'end';
  readonly size?: 'md' | 'lg';
}) {
  const stale = reading?.state === 'PRESENT' && !reading.current && !reading.lowConfidence;
  const range = reading?.normal && reading.state === 'PRESENT' && !stale ? reading.normal : null;
  return (
    <PipeReading
      label={label}
      align={align}
      size={size}
      notes={stale || extra || range ? (
        <>
          {range ? (
            <span className="w-32">
              <RangeBar value={reading!.numeric} normal={range} unit={reading!.unit} label={reading!.label} showValue={false} />
            </span>
          ) : null}
          {stale ? <span className="text-micro font-medium text-warning-text">读数过期</span> : null}
          {extra}
        </>
      ) : undefined}
    >
      <ReadingMetric reading={reading} />
    </PipeReading>
  );
}

function GroupNode({ group, layout, selectedDeviceId, onInspect }: {
  readonly group: FlowGroup;
  readonly layout: 'pair' | 'row';
  readonly selectedDeviceId?: string;
  readonly onInspect: (deviceId: string) => void;
}) {
  const total = group.tiles.length;
  return (
    <PlantFlowNode
      label={`${group.title}，${total} 台中 ${group.running} 台运行`}
      title={group.title}
      count={total > 0 ? `${group.running}/${total}` : undefined}
      layout={layout}
      tiles={total > 0 ? group.tiles.map((tile) => (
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
      )) : undefined}
      note={total === 0 ? { text: '未登记设备', tone: 'muted' } : group.note}
    />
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
    <PlantFlowNode label="末端" title="末端" layout="list" note={zones.length > shown.length ? { text: `另有 ${zones.length - shown.length} 个`, tone: 'muted' } : null}>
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
    </PlantFlowNode>
  );
}

function flowText(reading: PlantReading | null, prefix = ''): ReactNode {
  return reading?.state === 'PRESENT'
    ? <span className="font-mono text-micro text-subtle-foreground">{prefix}{reading.display} {reading.unit ?? ''}</span>
    : null;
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
  const lowDeltaT = schematic.anomalies.some((item) => item.code === 'LOW_DELTA_T_HIGH_FLOW');
  const { chilled, condenser } = schematic;

  return (
    <Panel role="region" aria-label="冷站流程">
      <PanelHeader
        title="冷站流程"
        caption="点设备看详情"
        action={(
          <div className="flex items-center gap-4">
            <div className="hidden @4xl/main:block"><EquipmentStateLegend /></div>
            <PanelLink to="/operations/trends" search={{ site: siteId, preset: 'pump-hydraulics' }}>水力趋势</PanelLink>
          </div>
        )}
      />
      <PlantLoopDiagram
        condenser={schematic.hasCondenserLoop ? {
          active: schematic.coolingFlowActive,
          top: <FlowReading label="进塔" reading={condenser.enteringTowerTemp} align="center" />,
          center: <FlowReading label="与湿球差" reading={condenser.approachTemp} align="center" size="lg" />,
          bottom: <FlowReading label="出塔" reading={condenser.leavingTowerTemp} extra={flowText(condenser.flowRate)} />,
          towers: <GroupNode group={groups.towers} layout="pair" selectedDeviceId={selectedDeviceId} onInspect={onInspect} />,
          pumps: <GroupNode group={groups.coolingPumps} layout="pair" selectedDeviceId={selectedDeviceId} onInspect={onInspect} />,
        } : undefined}
        chilled={{
          active: schematic.chilledFlowActive,
          top: <FlowReading label="供水" reading={chilled.supplyTemp} align="center" />,
          center: (
            <FlowReading
              label="供回温差"
              reading={chilled.deltaT}
              align="center"
              size="lg"
              extra={(
                <>
                  {lowDeltaT ? <span className="text-micro font-medium text-warning-text">大流量小温差</span> : null}
                  {flowText(chilled.differentialPressure, '压差 ')}
                </>
              )}
            />
          ),
          bottom: <FlowReading label="回水" reading={chilled.returnTemp} align="end" extra={flowText(chilled.flowRate)} />,
          pumps: <GroupNode group={groups.chilledPumps} layout="pair" selectedDeviceId={selectedDeviceId} onInspect={onInspect} />,
        }}
        chillers={<GroupNode group={groups.chillers} layout="row" selectedDeviceId={selectedDeviceId} onInspect={onInspect} />}
        terminals={<TerminalNode zones={schematic.zones} indoor={schematic.ambient.indoorTemp} selectedDeviceId={selectedDeviceId} onInspect={onInspect} />}
      />
    </Panel>
  );
});
