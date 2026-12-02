import { Panel, PanelHeader } from '@/blocks/panel';
import { HeatmapChartCard } from '@/components/heatmap-chart-card';
import { InfoTip } from '@/components/info-tip';
import { Button } from '@/components/ui/button';
import { DeltaBadge } from '@/components/ui/delta-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { formatEnergyKWh, type Breakdown } from '@/features/breakdown/breakdown-model';
import { CATEGORY_COLOR, CATEGORY_LABEL, UNALLOCATED } from '@/features/breakdown/components/EnergyDestination';
import type { useEnergyBreakdown } from '@/features/breakdown/query';
import { formatDecimal } from '@/lib/operator-format';
import { relativeChange } from '../model';
import { useHourlyHeatmap } from '../query';
import { MeterBalanceRow } from './EfficiencyPanels';

interface Slice {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  readonly energyKWh: number;
  readonly previousKWh: number | null;
}

function slices(breakdown: Breakdown, previous: Breakdown | null | undefined): Slice[] {
  const before = new Map(previous?.categories.map((entry) => [entry.category, entry.energyKWh]) ?? []);
  const rows: Slice[] = breakdown.categories
    .filter((entry) => entry.metered > 0)
    .map((entry) => ({
      key: entry.category,
      label: CATEGORY_LABEL[entry.category],
      color: CATEGORY_COLOR[entry.category],
      energyKWh: entry.energyKWh,
      previousKWh: before.get(entry.category) ?? null,
    }));
  // A negative remainder means the sub-meters overshoot the total: the meter check says so, the ring cannot draw it.
  if (breakdown.unallocatedKWh !== null && breakdown.unallocatedKWh > 0) {
    rows.push({ key: 'UNALLOCATED', label: UNALLOCATED, color: CATEGORY_COLOR.UNALLOCATED, energyKWh: breakdown.unallocatedKWh, previousKWh: previous?.unallocatedKWh ?? null });
  }
  return rows;
}

const RADIUS = 56;
const STROKE = 18;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** A ring of the period's electricity by category, the whole in its middle. */
function Ring({ parts, total }: { readonly parts: readonly Slice[]; readonly total: number }) {
  const sum = parts.reduce((acc, part) => acc + part.energyKWh, 0);
  const gap = parts.length > 1 ? 3 : 0;
  let offset = 0;
  const [value, unit] = formatEnergyKWh(total).split(' ');
  return (
    <svg viewBox="0 0 140 140" className="size-36 shrink-0" role="img" aria-label={`用电构成，合计 ${formatEnergyKWh(total)}`}>
      <circle cx="70" cy="70" r={RADIUS} fill="none" stroke="var(--muted)" strokeWidth={STROKE} />
      {sum > 0 ? parts.map((part) => {
        const length = (part.energyKWh / sum) * CIRCUMFERENCE;
        const dash = Math.max(0, length - gap);
        const circle = (
          <circle
            key={part.key}
            cx="70"
            cy="70"
            r={RADIUS}
            fill="none"
            stroke={part.color}
            strokeWidth={STROKE}
            strokeDasharray={`${dash} ${CIRCUMFERENCE - dash}`}
            strokeDashoffset={-offset}
            transform="rotate(-90 70 70)"
          />
        );
        offset += length;
        return circle;
      }) : null}
      <text x="70" y="70" textAnchor="middle" className="fill-foreground text-base font-semibold tabular-nums">{value}</text>
      <text x="70" y="88" textAnchor="middle" className="fill-subtle-foreground text-xs">{unit}</text>
    </svg>
  );
}

/** 用电构成: where the period's electricity went by category, each against the same span before. */
export function CompositionPanel({ result, previousLabel }: { readonly result: ReturnType<typeof useEnergyBreakdown>; readonly previousLabel: string }) {
  const { machines, registry, query, previous } = result;
  const breakdown = query.data;
  const header = (
    <PanelHeader
      title={<span className="flex items-center gap-1.5">用电构成<InfoTip>按各设备电表统计；总电表减去各设备电表的部分记为未单独计量</InfoTip></span>}
      caption={`比${previousLabel}`}
    />
  );
  if (registry.isPending || (machines !== null && machines.length > 0 && query.isPending)) {
    return <Panel role="region" aria-label="用电构成">{header}<div className="flex items-center gap-5 p-4"><Skeleton className="size-36 rounded-full" /><div className="flex flex-1 flex-col gap-2.5">{[0, 1, 2, 3].map((key) => <Skeleton key={key} className="h-4 rounded-md" />)}</div></div></Panel>;
  }
  if (machines !== null && machines.length === 0) {
    return <Panel role="region" aria-label="用电构成">{header}<p className="px-4 py-10 text-center text-sm text-muted-foreground">冷站未登记用电设备，接入设备电表后按设备统计</p></Panel>;
  }
  if (query.isError || !breakdown) {
    return <Panel role="region" aria-label="用电构成">{header}<div className="flex items-center justify-between gap-3 p-4 text-sm text-muted-foreground">各设备用电暂时无法读取<Button variant="outline" size="sm" onClick={() => void query.refetch()}>重试</Button></div></Panel>;
  }
  const parts = slices(breakdown, previous.data);
  const total = breakdown.totalKWh ?? breakdown.subMeteredKWh;
  if (parts.length === 0 || total <= 0) {
    return <Panel role="region" aria-label="用电构成">{header}<p className="px-4 py-10 text-center text-sm text-muted-foreground">所选时段暂无设备电表读数</p></Panel>;
  }
  return (
    <Panel role="region" aria-label="用电构成">
      {header}
      <div className="flex flex-1 items-center gap-5 p-4">
        <Ring parts={parts} total={total} />
        <table aria-label="各类设备用电" className="min-w-0 flex-1 text-xs tabular-nums">
          <tbody>
            {parts.map((part) => {
              const change = relativeChange(part.energyKWh, part.previousKWh);
              return (
                <tr key={part.key}>
                  <td className="w-full py-1.5">
                    <span className="flex items-center gap-2"><span className="size-2 shrink-0 rounded-xs" style={{ background: part.color }} aria-hidden="true" /><span className="truncate">{part.label}</span></span>
                  </td>
                  <td className="py-1.5 pl-3 text-right whitespace-nowrap font-semibold">{formatDecimal(part.energyKWh, 0)}</td>
                  <td className="py-1.5 pl-3 text-right whitespace-nowrap text-muted-foreground">{formatDecimal((part.energyKWh / total) * 100, 1)}%</td>
                  <td className="py-1.5 pl-3 text-right whitespace-nowrap">{change === null ? <span className="text-muted-foreground">—</span> : <DeltaBadge delta={change} invert variant="text" showIcon={false} />}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <MeterBalanceRow breakdown={breakdown} />
    </Panel>
  );
}

const HOURS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0'));

/** 近 7 天用电节律: each Site-local hour of the last week, darker where more electricity went. */
export function RhythmPanel() {
  const heatmap = useHourlyHeatmap(7);
  if (heatmap.isPending) {
    return <Panel role="region" aria-label="近 7 天用电节律"><PanelHeader title="近 7 天用电节律" /><Skeleton className="m-4 h-44 rounded-md" /></Panel>;
  }
  if (heatmap.isError || !heatmap.data) {
    return <Panel role="region" aria-label="近 7 天用电节律"><PanelHeader title="近 7 天用电节律" /><div className="flex items-center justify-between gap-3 p-4 text-sm text-muted-foreground">暂时无法获取近 7 天用电<Button variant="outline" size="sm" onClick={() => void heatmap.refetch()}>重试</Button></div></Panel>;
  }
  return (
    <HeatmapChartCard
      role="region"
      aria-label="近 7 天用电节律"
      title="近 7 天用电节律"
      deltaLabel="每格 1 小时，越深用电越多"
      unit="kWh"
      rows={heatmap.data.map((day) => ({ label: day.label, values: [...day.values] }))}
      columns={HOURS}
      columnLabelEvery={6}
      valueFormatter={(value) => formatDecimal(value, 0)}
    />
  );
}
