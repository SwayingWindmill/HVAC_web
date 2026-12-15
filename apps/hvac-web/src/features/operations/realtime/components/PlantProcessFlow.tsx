import { memo, useMemo, type ReactNode } from 'react';
import { Panel, PanelHeader, PanelLink } from '@/blocks/panel';
import { EquipmentStateLegend, EquipmentTile } from '@/components/hvac/equipment-symbol';
import type { EquipmentKind } from '@/components/hvac/equipment-symbol-model';
import { PipeReading, PlantFlowNode, PlantLoopDiagram } from '@/components/hvac/plant-flow-diagram';
import { RangeBar } from '@/components/hvac/range-bar';
import { stripEndpointSuffix } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { ReadingMetric } from '../device-presentation';
import type { HydraulicNodeView, HydraulicSchematicModel } from '../hydraulic-schematic-model';
import type { PlantReading } from '../plant-model';
import { flowGroup, type FlowGroup, type FlowTile } from '../process-flow-model';

// The plant as an operator pictures it: the condenser loop on the left, the chilled-water loop on the right,
// the chillers between them. Pipes carry their temperatures and flows; equipment shows as small grouped tiles
// that open the device inspector. 实时运行 and 运行控制 draw this same canvas: the control page passes an overlay
// that draws each machine as a selectable card carrying its command progress and locks. Nothing here sends a command.

/** What a page layers over the canvas's machines; the canvas keeps the readings, symbols and states. */
export interface PlantFlowOverlay {
  /** One machine's card, in place of its bare tile. The tile carries the shared symbol state. */
  readonly renderDevice: (tile: FlowTile, kind: EquipmentKind) => ReactNode;
  /** Hide machines a page filter leaves out; a group with none left says so. */
  readonly isVisible?: (deviceId: string) => boolean;
}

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

function GroupNode({ group, layout, selectedDeviceId, onInspect, overlay }: {
  readonly group: FlowGroup;
  readonly layout: 'pair' | 'row';
  readonly selectedDeviceId?: string;
  readonly onInspect: (deviceId: string) => void;
  readonly overlay?: PlantFlowOverlay;
}) {
  const total = group.tiles.length;
  const shown = overlay?.isVisible ? group.tiles.filter((tile) => overlay.isVisible!(tile.deviceId)) : group.tiles;
  const note = total === 0
    ? { text: '未登记设备', tone: 'muted' as const }
    : shown.length === 0
      ? { text: '没有异常或锁定', tone: 'muted' as const }
      // Each overlay card already carries its own lead reading; keep only the fault or offline line.
      : overlay && group.note?.tone === 'neutral' ? null : group.note;
  return (
    <PlantFlowNode
      label={`${group.title}，${total} 台中 ${group.running} 台运行`}
      title={group.title}
      count={total > 0 ? `${group.running}/${total}` : undefined}
      layout={overlay ? 'stack' : layout}
      tiles={shown.length > 0 ? shown.map((tile) => (overlay ? (
        <span key={tile.deviceId} className="contents">{overlay.renderDevice(tile, group.kind)}</span>
      ) : (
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
      ))) : undefined}
      note={note}
    />
  );
}

function terminalZoneLabel(node: HydraulicNodeView, index: number, total: number): { readonly display: string; readonly fullName: string } {
  const fullName = stripEndpointSuffix(node.device.name).trim() || stripEndpointSuffix(node.device.row.device.displayName).trim();
  const hasChinese = /[\u4e00-\u9fff]/.test(fullName);
  const display = hasChinese ? fullName : total > 1 ? `室内温湿度 ${index + 1}` : '室内温湿度';
  return { display, fullName };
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
      ) : shown.map((node, index) => {
        const label = terminalZoneLabel(node, index, shown.length);
        return (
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
              <span className="truncate text-muted-foreground" title={label.fullName}>{label.display}</span>
              <span className="shrink-0 font-mono text-foreground">{node.primaryReading?.state === 'PRESENT' ? `${node.primaryReading.display} ${node.primaryReading.unit ?? ''}` : '—'}</span>
            </span>
            {node.secondaryReading?.state === 'PRESENT' ? (
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate text-subtle-foreground">{node.secondaryReading.label}</span>
                <span className="shrink-0 font-mono text-foreground">{node.secondaryReading.display} {node.secondaryReading.unit ?? ''}</span>
              </span>
            ) : null}
          </button>
        );
      })}
    </PlantFlowNode>
  );
}

function flowText(reading: PlantReading | null, prefix = ''): ReactNode {
  return reading?.state === 'PRESENT'
    ? <span className="font-mono text-micro text-subtle-foreground">{prefix}{reading.display} {reading.unit ?? ''}</span>
    : null;
}

export interface PlantFlowCanvasProps {
  readonly schematic: HydraulicSchematicModel;
  readonly lockedAssetIds: ReadonlySet<string>;
  readonly selectedDeviceId?: string;
  readonly onInspect: (deviceId: string) => void;
  /** Commands in flight, by device: the symbols draw them over the base state. */
  readonly commandingDeviceIds?: ReadonlySet<string>;
  readonly overlay?: PlantFlowOverlay;
}

/** The plant drawing itself, without a panel: the realtime page frames it below, the control page in its own panel. */
export const PlantFlowCanvas = memo(function PlantFlowCanvas({ schematic, lockedAssetIds, selectedDeviceId, onInspect, commandingDeviceIds, overlay }: PlantFlowCanvasProps) {
  const groups = useMemo(() => ({
    towers: flowGroup('冷却塔', 'cooling-tower', schematic.towers, lockedAssetIds, commandingDeviceIds),
    coolingPumps: flowGroup('冷却泵', 'condenser-pump', schematic.coolingPumps, lockedAssetIds, commandingDeviceIds),
    chillers: flowGroup('冷水机组', 'chiller', schematic.chillers, lockedAssetIds, commandingDeviceIds),
    chilledPumps: flowGroup('冷冻泵', 'chilled-water-pump', schematic.chilledPumps, lockedAssetIds, commandingDeviceIds),
  }), [commandingDeviceIds, lockedAssetIds, schematic]);
  const lowDeltaT = schematic.anomalies.some((item) => item.code === 'LOW_DELTA_T_HIGH_FLOW');
  const { chilled, condenser } = schematic;
  const node = (group: FlowGroup, layout: 'pair' | 'row') => (
    <GroupNode group={group} layout={layout} selectedDeviceId={selectedDeviceId} onInspect={onInspect} overlay={overlay} />
  );

  return (
    <PlantLoopDiagram
      density={overlay ? 'detailed' : 'compact'}
      condenser={schematic.hasCondenserLoop ? {
        active: schematic.coolingFlowActive,
        top: <FlowReading label="进塔" reading={condenser.enteringTowerTemp} align="center" />,
        center: <FlowReading label="与湿球差" reading={condenser.approachTemp} align="center" size="lg" />,
        bottom: <FlowReading label="出塔" reading={condenser.leavingTowerTemp} extra={flowText(condenser.flowRate)} />,
        towers: node(groups.towers, 'pair'),
        pumps: node(groups.coolingPumps, 'pair'),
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
        pumps: node(groups.chilledPumps, 'pair'),
      }}
      chillers={node(groups.chillers, 'row')}
      terminals={<TerminalNode zones={schematic.zones} indoor={schematic.ambient.indoorTemp} selectedDeviceId={selectedDeviceId} onInspect={onInspect} />}
    />
  );
});

export const PlantProcessFlow = memo(function PlantProcessFlow({ schematic, lockedAssetIds, siteId, selectedDeviceId, onInspect }: {
  readonly schematic: HydraulicSchematicModel;
  readonly lockedAssetIds: ReadonlySet<string>;
  readonly siteId: string;
  readonly selectedDeviceId?: string;
  readonly onInspect: (deviceId: string) => void;
}) {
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
      <PlantFlowCanvas schematic={schematic} lockedAssetIds={lockedAssetIds} selectedDeviceId={selectedDeviceId} onInspect={onInspect} />
    </Panel>
  );
});
