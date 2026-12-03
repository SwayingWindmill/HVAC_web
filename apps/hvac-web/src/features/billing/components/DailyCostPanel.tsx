import { useCallback, useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ReferenceLine, XAxis, YAxis, type BarShapeProps } from 'recharts';
import { Panel, PanelHeader } from '@/blocks/panel';
import { InfoTip } from '@/components/info-tip';
import { HORIZONTAL_GRID, ChartContainer, ChartTooltip, type ChartConfig } from '@/components/ui/chart';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { PERIOD_COLOR } from '@/features/tariff/period-presentation';
import { formatDecimal } from '@/lib/operator-format';
import { formatBillingMonthLabel, type MonthlyBudgetProgressSummary } from '../billing-model';

// The month's estimated cost day by day: grey on days billed at the non-working-day price, a warm ▲ over days
// whose meter readings were thrown out, and the budget's daily share as a dashed line. The cost split by price
// period sits under it, sharing the period colours used on the tariff pages.

const config = { dailyCostCny: { label: '当日估算电费', color: 'var(--chart-1)' } } satisfies ChartConfig;

interface DayBar {
  readonly dayLabel: string;
  readonly dateKey: string;
  readonly dailyCostCny: number | null;
  readonly nonWorkday: boolean;
  readonly invalidReading: boolean;
}

function formatYuan(amount: number | null): string {
  return amount === null ? '—' : `¥${formatDecimal(amount, 2)}`;
}

function formatAxisYuan(value: number): string {
  return value >= 10_000 ? `${formatDecimal(value / 10_000, 1)}万` : formatDecimal(value, 0);
}

export interface DailyCostPanelProps {
  readonly summary: MonthlyBudgetProgressSummary;
  readonly nonWorkdays: ReadonlySet<string>;
  readonly invalidReadingDays: ReadonlySet<string>;
  readonly isPending: boolean;
  readonly errorMessage: string | null;
}

export function DailyCostPanel({ summary, nonWorkdays, invalidReadingDays, isPending, errorMessage }: DailyCostPanelProps) {
  const [mode, setMode] = useState<'chart' | 'table'>('chart');
  const monthText = formatBillingMonthLabel(summary.window.billingMonth);
  const priced = summary.pricingState === 'PRICED';
  const dailyBudget = summary.budgetAmountCny !== null ? summary.budgetAmountCny / summary.window.daysInMonth : null;
  const bars = useMemo<DayBar[]>(
    () =>
      summary.dailySeries.map((point) => ({
        dayLabel: `${point.dayOfMonth}`,
        dateKey: point.dateKey,
        dailyCostCny: point.dailyCostCny,
        nonWorkday: nonWorkdays.has(point.dateKey),
        invalidReading: invalidReadingDays.has(point.dateKey),
      })),
    [summary.dailySeries, nonWorkdays, invalidReadingDays],
  );
  const renderBar = useCallback((props: BarShapeProps) => <DayBarShape {...props} bar={bars[props.index]} />, [bars]);
  const hasTou = priced && summary.touPeriods.some((period) => period.costCny > 0);

  return (
    <Panel aria-label="逐日估算电费" className="flex flex-col">
      <PanelHeader
        title="逐日估算电费"
        caption={`${monthText} · 灰色为周末与节假日`}
        action={
          priced && !isPending ? (
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={mode}
              onValueChange={(value) => {
                if (value === 'chart' || value === 'table') setMode(value);
              }}
              aria-label="逐日估算电费视图切换"
            >
              <ToggleGroupItem value="chart" className="text-xs">图表</ToggleGroupItem>
              <ToggleGroupItem value="table" className="text-xs">表格</ToggleGroupItem>
            </ToggleGroup>
          ) : undefined
        }
      />
      <div className="flex flex-1 flex-col gap-3 px-4 pt-3 pb-4">
        {isPending ? (
          <Skeleton className="h-[260px] w-full" />
        ) : errorMessage ? (
          <EmptyChart title="无法读取当月冷站估算电费" detail={errorMessage} />
        ) : !priced ? (
          <EmptyChart
            title={
              summary.pricingState === 'NO_DATA'
                ? summary.window.state === 'FUTURE'
                  ? `${monthText}尚未开始`
                  : `${monthText}暂无冷站电表读数`
                : '分时电价覆盖全月后显示逐日估算电费'
            }
            detail={
              summary.pricingState === 'NO_DATA'
                ? null
                : `已计量 ${formatDecimal(summary.totalEnergyKWh ?? 0, 0)} kWh，其中 ${formatDecimal(summary.unpricedKWh, 0)} kWh 缺少分时电价`
            }
          />
        ) : mode === 'table' ? (
          <div className="max-h-[260px] overflow-y-auto">
            <Table aria-label="逐日估算电费">
              <TableHeader>
                <TableRow>
                  <TableHead>日期</TableHead>
                  <TableHead className="text-right">当日估算电费</TableHead>
                  <TableHead className="text-right">累计估算电费</TableHead>
                  <TableHead className="text-right">预算匀速参考</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {summary.dailySeries.map((point) => (
                  <TableRow key={point.dateKey} className="tabular-nums">
                    <TableCell>
                      {point.dateKey}
                      {nonWorkdays.has(point.dateKey) ? <span className="ml-1.5 text-xs text-muted-foreground">休</span> : null}
                    </TableCell>
                    <TableCell className="text-right">{formatYuan(point.dailyCostCny)}</TableCell>
                    <TableCell className="text-right font-medium">{formatYuan(point.cumulativeCostCny)}</TableCell>
                    <TableCell className="text-right text-muted-foreground">{formatYuan(point.linearBudgetCny)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <>
            <ChartContainer config={config} className="aspect-auto h-[260px] w-full">
              <BarChart data={bars} margin={{ left: 4, right: 8, top: 18 }}>
                <CartesianGrid {...HORIZONTAL_GRID} />
                <XAxis dataKey="dayLabel" tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={12} />
                <YAxis tickLine={false} axisLine={false} width={48} domain={[0, 'auto']} tickFormatter={formatAxisYuan} />
                <ChartTooltip
                  cursor={false}
                  content={({ active, payload }) => {
                    const bar = bars.find((item) => Object.is(item, payload?.[0]?.payload));
                    if (!active || !bar) return null;
                    return (
                      <div className="grid min-w-36 gap-1 rounded-lg border bg-background px-2.5 py-1.5 text-xs shadow-xl">
                        <p className="font-medium tabular-nums">
                          {bar.dateKey}
                          {bar.nonWorkday ? <span className="ml-1.5 text-muted-foreground">周末或节假日</span> : null}
                        </p>
                        <p className="flex justify-between gap-4">
                          <span className="text-muted-foreground">估算电费</span>
                          <span className="tabular-nums">{formatYuan(bar.dailyCostCny)}</span>
                        </p>
                        {bar.invalidReading ? <p className="text-warning-text">▲ 当日有电表读数被剔除</p> : null}
                      </div>
                    );
                  }}
                />
                {dailyBudget !== null ? (
                  <ReferenceLine y={dailyBudget} stroke="var(--muted-foreground)" strokeDasharray="4 4" ifOverflow="extendDomain" />
                ) : null}
                <Bar dataKey="dailyCostCny" maxBarSize={22} isAnimationActive={false} shape={renderBar} />
              </BarChart>
            </ChartContainer>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <Legend swatch="bg-chart-1">工作日</Legend>
              <Legend swatch="bg-chart-5">周末与节假日</Legend>
              {invalidReadingDays.size > 0 ? (
                <span className="flex items-center gap-1.5"><span className="text-warning-text" aria-hidden="true">▲</span>有读数被剔除</span>
              ) : null}
              {dailyBudget !== null ? (
                <span className="flex items-center gap-1.5 tabular-nums">
                  <span className="w-3 border-t border-dashed border-muted-foreground" aria-hidden="true" />
                  日均预算 ¥{formatDecimal(dailyBudget, 0)}
                </span>
              ) : null}
            </div>
          </>
        )}
        {hasTou && !isPending && !errorMessage ? (
          <div className="mt-auto flex flex-col gap-2 border-t border-divider pt-3" aria-label="分时电费构成">
            <div className="flex items-center gap-1 text-xs font-medium text-foreground">
              分时电费构成
              <InfoTip>只含冷站电表有效读数按分时电价折算的电度电费，不含基本电费、力调电费与代征附加。</InfoTip>
            </div>
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
              {summary.touPeriods.map((period) =>
                period.shareRatio > 0 ? (
                  <span key={period.code} className="h-full" style={{ width: `${period.shareRatio * 100}%`, backgroundColor: PERIOD_COLOR[period.code] }} />
                ) : null,
              )}
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
              {summary.touPeriods.map((period) =>
                period.energyKWh > 0 ? (
                  <span key={period.code} className="flex items-center gap-1.5">
                    <span className="size-2 rounded-sm" style={{ backgroundColor: PERIOD_COLOR[period.code] }} aria-hidden="true" />
                    <span className="text-muted-foreground">{period.label}</span>
                    <span className="font-medium text-foreground">¥{formatDecimal(period.costCny, 0)}</span>
                    <span className="text-subtle-foreground">{formatDecimal(period.shareRatio * 100, 1)}%</span>
                  </span>
                ) : null,
              )}
            </div>
          </div>
        ) : null}
      </div>
    </Panel>
  );
}

/** One day's bar: grey on non-working days, with a warm ▲ above it when readings were thrown out that day. */
function DayBarShape({ x, y, width, height, bar }: BarShapeProps & { readonly bar: DayBar | undefined }) {
  const left = Number(x);
  const top = Number(y);
  const barWidth = Number(width);
  const barHeight = Math.max(0, Number(height));
  if (![left, top, barWidth].every(Number.isFinite)) return <g />;
  return (
    <g>
      <rect
        x={left}
        y={top}
        width={barWidth}
        height={barHeight}
        rx={2}
        fill={bar?.nonWorkday ? 'var(--chart-5)' : 'var(--color-dailyCostCny)'}
      />
      {bar?.invalidReading ? (
        <text x={left + barWidth / 2} y={top - 5} textAnchor="middle" fontSize={10} fill="var(--warning)">
          ▲
        </text>
      ) : null}
    </g>
  );
}

function Legend({ swatch, children }: { readonly swatch: string; readonly children: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={`size-2.5 rounded-sm ${swatch}`} aria-hidden="true" />
      {children}
    </span>
  );
}

function EmptyChart({ title, detail }: { readonly title: string; readonly detail: string | null }) {
  return (
    <div className="flex h-[260px] flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border px-6 text-center">
      <p className="text-sm font-medium text-foreground">{title}</p>
      {detail ? <p className="text-xs text-muted-foreground tabular-nums">{detail}</p> : null}
    </div>
  );
}
