import { memo, useCallback, useMemo } from 'react';
import { Panel, PanelHeader, PanelLink } from '@/blocks/panel';
import { Button } from '@/components/ui/button';
import { ComposedChart } from '@/components/ui/composed-chart';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { formatDecimal, getDateTimeFormatter } from '@/lib/operator-format';
import { buildTimeSlots, fillScalarSlots } from '../../trends/timeline';
import type { PlantHistory } from '../use-plant-history';
import { COOLING_KEY, POWER_KEY } from '../plant-trend';

export type TrendWindow = '6h' | '24h';

const SERIES = [
  { key: 'power', label: '冷站总功率', type: 'area' as const, color: 'var(--chart-1)' },
  { key: 'cooling', label: '瞬时制冷量', type: 'line' as const, color: 'var(--chart-2)' },
];

/** Cooling delivered against the power it took, in one kW chart, so the gap between them reads as the COP. */
export const PlantTrendPanel = memo(function PlantTrendPanel({ history, window, onWindow, siteId, timeZone }: {
  readonly history: PlantHistory;
  readonly window: TrendWindow;
  readonly onWindow: (window: TrendWindow) => void;
  readonly siteId: string;
  readonly timeZone: string;
}) {
  const slots = useMemo(
    () => buildTimeSlots({ fromMs: history.fromMs, toMs: history.toMs, granularity: 'QUARTER_HOUR', timeZone }),
    [history.fromMs, history.toMs, timeZone],
  );
  const power = history.series.get(POWER_KEY) ?? [];
  const cooling = history.series.get(COOLING_KEY) ?? [];
  const data = useMemo(() => {
    const powerSlots = fillScalarSlots(slots, power.map((point) => ({ periodStart: point.periodStart, value: point.average })));
    const coolingSlots = fillScalarSlots(slots, cooling.map((point) => ({ periodStart: point.periodStart, value: point.average })));
    return powerSlots.map((slot, index) => ({
      at: slot.startMs,
      power: slot.value === null ? null : Number(slot.value.toFixed(1)),
      cooling: coolingSlots[index]?.value == null ? null : Number(coolingSlots[index].value!.toFixed(0)),
    }));
  }, [cooling, power, slots]);
  const xDomain = useMemo<readonly [number, number]>(() => [history.fromMs, history.toMs], [history.fromMs, history.toMs]);
  const xFormatter = useCallback((value: unknown) => {
    const ms = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
    if (!Number.isFinite(ms)) return '';
    return getDateTimeFormatter('zh-CN', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));
  }, [timeZone]);
  const hasPower = power.length >= 2;
  const hasCooling = cooling.length >= 2;
  const yDigits = useMemo(() => {
    let maxVal = 0;
    for (const row of data) {
      if (hasPower && row.power !== null && Number.isFinite(row.power) && row.power > maxVal) {
        maxVal = row.power;
      }
      if (hasCooling && row.cooling !== null && Number.isFinite(row.cooling) && row.cooling > maxVal) {
        maxVal = row.cooling;
      }
    }
    return maxVal > 0 && maxVal < 5 ? 1 : 0;
  }, [data, hasCooling, hasPower]);
  const yFormatter = useCallback((value: number) => formatDecimal(value, yDigits), [yDigits]);
  const hours = window === '24h' ? 24 : 6;
  const missingSeriesNote = !hasPower && hasCooling
    ? '冷站总功率暂无历史读数'
    : !hasCooling && hasPower
      ? '瞬时制冷量暂无历史读数'
      : null;
  const renderedSeries = useMemo(
    () => SERIES.filter((item) => (item.key === 'power' ? hasPower : hasCooling)),
    [hasCooling, hasPower],
  );

  return (
    <Panel role="region" aria-label="制冷量与功率">
      <PanelHeader
        title="制冷量与功率"
        caption={missingSeriesNote ? `近 ${hours} 小时 · 15 分钟平均 · kW · ${missingSeriesNote}` : `近 ${hours} 小时 · 15 分钟平均 · kW`}
        action={(
          <div className="flex items-center gap-3">
            <ToggleGroup
              type="single"
              variant="outline"
              value={window}
              onValueChange={(value) => { if (value === '6h' || value === '24h') onWindow(value); }}
              aria-label="时间范围"
              spacing={0}
              className="h-7"
            >
              <ToggleGroupItem value="6h" className="h-7 px-2.5 text-xs">6 小时</ToggleGroupItem>
              <ToggleGroupItem value="24h" className="h-7 px-2.5 text-xs">24 小时</ToggleGroupItem>
            </ToggleGroup>
            <PanelLink to="/operations/trends" search={{ site: siteId }}>历史趋势</PanelLink>
          </div>
        )}
      />
      <div className="px-4 pt-3 pb-3">
        {!history.allowed ? (
          <p className="flex h-56 items-center justify-center text-sm text-muted-foreground">当前账号没有历史读数查看权限</p>
        ) : history.isPending ? <Skeleton className="h-56" /> : history.isError ? (
          <div className="flex h-56 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>历史读数暂时无法读取</span>
            <Button variant="outline" size="sm" onClick={history.refetch}>重试</Button>
          </div>
        ) : power.length < 2 && cooling.length < 2 ? (
          <p className="flex h-56 items-center justify-center text-sm text-muted-foreground">这段时间没有记录</p>
        ) : (
          <ComposedChart
            data={data}
            xKey="at"
            xType="number"
            xDomain={xDomain}
            xFormatter={xFormatter}
            series={renderedSeries}
            showGrid
            showYAxis
            showLegend
            yDomain="zero"
            yFormatter={yFormatter}
            animate={false}
            className="h-56"
          />
        )}
      </div>
    </Panel>
  );
});
