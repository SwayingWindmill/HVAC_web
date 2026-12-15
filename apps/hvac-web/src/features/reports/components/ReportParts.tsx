import type { ReactNode } from 'react';
import { Bar, CartesianGrid, Cell, ComposedChart, Line, XAxis, YAxis } from 'recharts';
import { Panel, PanelHeader, PanelLink } from '@/blocks/panel';
import { InfoTip } from '@/components/info-tip';
import { Badge } from '@/components/ui/badge';
import { HORIZONTAL_GRID, ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart';
import { Skeleton } from '@/components/ui/skeleton';
import type { PageSkeletonProps } from '@/components/hvac/page-skeleton';
import { SEVERITY_LABELS, SEVERITY_ORDER } from '@/features/alarms/alarm-presentation';
import { ruleFor } from '@/features/diagnostics/diagnostics-model';
import { costBasis, siteSavingsRate } from '@/features/savings/savings-model';
import { PERIOD_COLOR } from '@/features/tariff/period-presentation';
import { PERIOD_LABEL, PERIOD_ORDER, type DemandCharge } from '@/features/tariff/tariff-model';
import { formatDecimal } from '@/lib/operator-format';
import { isOneOf } from '@/lib/typed';
import { cn } from '@/lib/utils';
import type {
  AlarmSummary,
  ReportConditionAnchors,
  ReportLayeredEfficiency,
  ReportMeterBalance,
} from '../report-model';

// The panels a monthly or yearly report is laid out from, whichever source its figures come from.

export const monthLabel = (month: string) => `${month.slice(0, 4)} 年 ${Number(month.slice(5, 7))} 月`;
export const energyText = (value: number | null) => (value === null ? '—' : value >= 10_000 ? `${formatDecimal(value / 1000, 2)} MWh` : `${formatDecimal(value, 0)} kWh`);
/** The header every report view shares; each view adds the chip that says where its figures come from. */
export type ReportHeader = Omit<PageSkeletonProps['header'], 'meta'>;

/** What an archived report says of a figure only its owner keeps, worked out now. */
export const NOT_ARCHIVED = '未存档，按当前记录计算';

/** A month or year total for the big-number strip: kWh up to six figures, MWh beyond, so the strip never overflows. */
export function energyFigure(value: number | null): { readonly value: string | null; readonly unit: string } {
  if (value === null) return { value: null, unit: 'kWh' };
  return value >= 1_000_000 ? { value: formatDecimal(value / 1000, 1), unit: 'MWh' } : { value: formatDecimal(value, 0), unit: 'kWh' };
}

const axisNumber = (value: number) => formatDecimal(value, 0);

/** A quiet line under the last panel: where the figures come from, for the printed copy too. */
export function ReportFootnote({ children }: { readonly children: ReactNode }) {
  return <p className="px-1 text-xs text-muted-foreground">{children}</p>;
}

const electricityConfig = { electricityKWh: { label: '空调用电（kWh）', color: 'var(--chart-1)' } } satisfies ChartConfig;
const copConfig = { cop: { label: '综合能效（COP）', color: 'var(--chart-2)' } } satisfies ChartConfig;

export interface TrendRow {
  readonly label: string;
  readonly electricityKWh: number | null;
  readonly cop: number | null;
}

function ChartLabel({ color, children }: { readonly color: string; readonly children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <span className="size-2 rounded-sm" style={{ background: color }} aria-hidden="true" />
      {children}
    </span>
  );
}

/** Electricity by day (or month) with the highest one lit, and efficiency below it on its own scale. */
function EnergyTrend({ rows, unitLabel, emptyText }: { readonly rows: readonly TrendRow[]; readonly unitLabel: string; readonly emptyText: string }) {
  const hasEnergy = rows.some((row) => row.electricityKWh !== null);
  const hasCop = rows.some((row) => row.cop !== null);
  if (!hasEnergy && !hasCop) {
    return <p className="grid h-64 place-items-center text-sm text-muted-foreground">{emptyText}</p>;
  }
  const peak = Math.max(...rows.map((row) => row.electricityKWh ?? 0));
  return (
    <div className="flex flex-col gap-2">
      <ChartLabel color="var(--chart-1)">{unitLabel}</ChartLabel>
      <ChartContainer config={electricityConfig} className="aspect-auto h-52 w-full">
        <ComposedChart data={[...rows]} margin={{ left: 4, right: 4, top: 8 }} accessibilityLayer>
          <CartesianGrid {...HORIZONTAL_GRID} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={12} />
          <YAxis tickLine={false} axisLine={false} width={56} tickFormatter={axisNumber} />
          <ChartTooltip content={<ChartTooltipContent indicator="dot" />} />
          <Bar dataKey="electricityKWh" radius={[3, 3, 0, 0]} maxBarSize={22} isAnimationActive={false}>
            {rows.map((row) => <Cell key={row.label} fill="var(--color-electricityKWh)" fillOpacity={row.electricityKWh !== null && row.electricityKWh === peak && peak > 0 ? 1 : 0.4} />)}
          </Bar>
        </ComposedChart>
      </ChartContainer>
      <ChartLabel color="var(--chart-2)">综合能效 · COP</ChartLabel>
      {hasCop ? (
        <ChartContainer config={copConfig} className="aspect-auto h-28 w-full">
          <ComposedChart data={[...rows]} margin={{ left: 4, right: 4, top: 8 }} accessibilityLayer>
            <CartesianGrid {...HORIZONTAL_GRID} />
            <XAxis dataKey="label" scale="band" tickLine={false} axisLine={false} tickMargin={8} minTickGap={12} />
            <YAxis tickLine={false} axisLine={false} width={56} domain={['auto', 'auto']} />
            <ChartTooltip content={<ChartTooltipContent indicator="dot" />} />
            <Line dataKey="cop" stroke="var(--color-cop)" strokeWidth={2} dot={{ r: 2.5, strokeWidth: 0, fill: 'var(--color-cop)' }} connectNulls isAnimationActive={false} />
          </ComposedChart>
        </ChartContainer>
      ) : (
        <p className="grid h-28 place-items-center text-xs text-muted-foreground">无能效数据</p>
      )}
    </div>
  );
}

/** The page's anchor: energy by day (or month), the busiest one named in the title bar. */
export function TrendPanel({ title, caption, rows, unitLabel, emptyText, crossGapKWh, crossGapInfo, action }: {
  readonly title: string;
  readonly caption?: ReactNode;
  readonly rows: readonly TrendRow[];
  readonly unitLabel: string;
  readonly emptyText: string;
  readonly crossGapKWh?: number;
  readonly crossGapInfo?: string;
  readonly action?: ReactNode;
}) {
  return (
    <Panel role="region" aria-label={title} className="break-inside-avoid">
      <PanelHeader title={title} caption={caption} action={action} />
      <div className="flex flex-col gap-2 px-4 pt-3 pb-4">
        {crossGapKWh && crossGapKWh > 0 ? (
          <p className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
            另有中断后补计电量 {formatDecimal(crossGapKWh, 1)} kWh
            <InfoTip>{crossGapInfo}</InfoTip>
          </p>
        ) : null}
        <EnergyTrend rows={rows} unitLabel={unitLabel} emptyText={emptyText} />
      </div>
    </Panel>
  );
}

/** Each day's efficiency as a quiet line: where the month ran well and where it slipped. */
export function CopTrendPanel({ rows, caption }: { readonly rows: readonly TrendRow[]; readonly caption?: ReactNode }) {
  const hasCop = rows.some((row) => row.cop !== null);
  return (
    <Panel role="region" aria-label="能效走势" className="break-inside-avoid">
      <PanelHeader title="能效走势" caption={caption ?? '每日综合能效 COP'} />
      {hasCop ? (
        <ChartContainer config={copConfig} className="aspect-auto h-36 w-full px-2 pt-3 pb-1">
          <ComposedChart data={[...rows]} margin={{ left: 0, right: 8, top: 8 }} accessibilityLayer>
            <CartesianGrid {...HORIZONTAL_GRID} />
            <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={6} minTickGap={16} />
            <YAxis tickLine={false} axisLine={false} width={40} domain={['auto', 'auto']} />
            <ChartTooltip content={<ChartTooltipContent indicator="dot" />} />
            <Line dataKey="cop" stroke="var(--color-cop)" strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
          </ComposedChart>
        </ChartContainer>
      ) : <p className="grid h-36 place-items-center text-sm text-muted-foreground">无能效数据</p>}
    </Panel>
  );
}

export interface PeriodLine {
  readonly code: string;
  readonly energyKWh: number;
  readonly cost: number;
  readonly rate: number;
}

interface CostLine {
  readonly key: string;
  readonly label: string;
  readonly detail: string;
  readonly color: string;
  readonly cost: number | null;
  readonly info?: string;
}

/**
 * Where the money went: one segmented bar by cost, then a line per time-of-use period and demand charge, then the
 * total. Narrow enough for the 352px side column.
 */
export function CostBreakdown({ periods, charges, chargesNote, energyKWh }: {
  readonly periods: readonly PeriodLine[];
  readonly charges: readonly DemandCharge[] | null;
  readonly chargesNote?: string;
  readonly energyKWh: number;
}) {
  const lines: CostLine[] = [
    ...periods.map((period) => {
      const known = isOneOf(PERIOD_ORDER, period.code) ? period.code : null;
      return {
        key: period.code,
        label: known ? `${PERIOD_LABEL[known]}时段` : '其他时段',
        detail: `${formatDecimal(period.energyKWh, 0)} kWh · ${formatDecimal(period.rate, 2)} 元`,
        color: known ? PERIOD_COLOR[known] : 'var(--muted-foreground)',
        cost: period.cost,
      };
    }),
    ...(charges ?? []).map((charge) => ({
      key: `demand-${charge.code}`,
      label: `需量（${PERIOD_LABEL[charge.code]}段）`,
      detail: `${charge.peak ? `${formatDecimal(charge.peak.demandKW, 1)} kW` : '—'} · ${formatDecimal(charge.ratePerKW, 0)} 元/kW`,
      color: 'var(--foreground)',
      cost: charge.charge,
      ...(chargesNote ? { info: chargesNote } : {}),
    })),
  ];
  const total = lines.reduce((sum, line) => sum + (line.cost ?? 0), 0);
  return (
    <div className="flex flex-col gap-3 px-4 pt-4 pb-3">
      <div className="flex h-3 gap-0.5 overflow-hidden rounded-full bg-secondary" aria-hidden="true">
        {lines.filter((line) => (line.cost ?? 0) > 0).map((line) => <span key={line.key} style={{ flexGrow: line.cost ?? 0, background: line.color }} />)}
      </div>
      <table className="w-full text-sm tabular-nums" aria-label="电费构成">
        <tbody>
          {lines.map((line) => (
            <tr key={line.key} className="border-b border-divider">
              <td className="py-2 pr-2 align-top">
                <span className="flex items-center gap-2 font-medium whitespace-nowrap">
                  <span className="size-2 shrink-0 rounded-sm" style={{ background: line.color }} aria-hidden="true" />
                  {line.label}
                  {line.info ? <InfoTip>{line.info}</InfoTip> : null}
                </span>
                <span className="block pl-4 text-xs text-muted-foreground">{line.detail}</span>
              </td>
              <td className="py-2 text-right align-top">
                <span className="block font-semibold whitespace-nowrap">{line.cost === null ? '—' : `¥${formatDecimal(line.cost, 0)}`}</span>
                <span className="block text-xs text-muted-foreground">{total > 0 && line.cost ? `${formatDecimal((line.cost / total) * 100, 1)}%` : '—'}</span>
              </td>
            </tr>
          ))}
          <tr>
            <td className="pt-2.5 pr-2">
              <span className="block font-semibold">合计</span>
              <span className="block text-xs text-muted-foreground">{energyText(energyKWh)} · 均价 {energyKWh > 0 ? formatDecimal(total / energyKWh, 3) : '—'} 元</span>
            </td>
            <td className="pt-2.5 text-right align-top text-base font-semibold whitespace-nowrap">¥{formatDecimal(total, 0)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** The cost panel: the breakdown (or why there is none), then any bills the utility has confirmed. */
export function CostPanel({ caption, siteId, children, bills }: {
  readonly caption: ReactNode;
  readonly siteId: string;
  readonly children: ReactNode;
  readonly bills?: ReactNode;
}) {
  return (
    <Panel role="region" aria-label="电费构成" className="break-inside-avoid">
      <PanelHeader
        title={<span className="flex items-center gap-1.5">电费构成<InfoTip>按站点分时电价估算；各时段与合计分别取整，可能存在 1 元尾差</InfoTip></span>}
        caption={caption}
        action={<PanelLink to="/energy-analysis/billing" search={{ site: siteId }}>电费账单</PanelLink>}
      />
      {children}
      {bills}
    </Panel>
  );
}

/** Why a cost panel has no breakdown. */
export function CostMissing({ children }: { readonly children: ReactNode }) {
  return <p className="px-4 py-6 text-sm text-muted-foreground">{children}</p>;
}

export interface SavingsFigures {
  readonly days: number;
  readonly unpricedHours: number;
  readonly adjustedBaselineKWh: number;
  readonly avoidedKWh: number;
  readonly avoidedCost: number;
  readonly plantKWh: number;
}

function Fact({ label, children, info }: { readonly label: string; readonly children: ReactNode; readonly info?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="flex items-center gap-1 text-xs text-muted-foreground">{label}{info ? <InfoTip>{info}</InfoTip> : null}</dt>
      <dd className="text-metric-md font-semibold tabular-nums">{children}</dd>
    </div>
  );
}

const Unit = ({ children }: { readonly children: ReactNode }) => <span className="ml-0.5 text-xs font-medium text-subtle-foreground">{children}</span>;

/** The period's verified savings: money, energy and rate side by side, and which measures they come from. */
export function SavingsPanel({ siteId, totals, note, footer }: {
  readonly siteId: string;
  /** null while it loads; undefined when it cannot be read. */
  readonly totals: SavingsFigures | null | undefined;
  readonly note: string;
  readonly footer?: ReactNode;
}) {
  const verified = totals != null && totals.days > 0;
  const rate = totals ? siteSavingsRate(totals) : null;
  return (
    <Panel role="region" aria-label="节能成效" className="break-inside-avoid">
      <PanelHeader title="节能成效" caption={note} action={<PanelLink to="/energy-analysis/conservation" search={{ site: siteId, tab: 'verified' }}>已核实措施</PanelLink>} />
      <div className="flex flex-1 flex-col gap-3 px-4 pt-3 pb-4">
        {totals === null ? <Skeleton className="h-11" /> : (
          <dl className="flex flex-wrap gap-x-6 gap-y-3">
            <Fact label="节省电费" info={`对比未实施措施时的预计用电（按实际供冷量与气候调整）；${totals ? costBasis(totals) : '按分时电价计算'}`}>{verified ? `¥${formatDecimal(totals.avoidedCost, 0)}` : '—'}</Fact>
            <Fact label="节电量">{verified ? <>{formatDecimal(totals.avoidedKWh, 0)}<Unit>kWh</Unit></> : '—'}</Fact>
            <Fact label="节电率" info="节电量 ÷（冷站同期用电 + 节电量）">{rate === null ? '—' : <>{formatDecimal(rate * 100, 1)}<Unit>%</Unit></>}</Fact>
          </dl>
        )}
        {totals === undefined ? <p className="text-xs text-muted-foreground">节能统计暂时无法读取</p> : totals && !verified ? <p className="text-xs text-muted-foreground">该时段无统计结果</p> : null}
        {footer ? <div className="border-t border-divider pt-3 text-xs leading-5 text-muted-foreground">{footer}</div> : null}
      </div>
    </Panel>
  );
}

function Count({ label, value, unit, detail }: { readonly label: string; readonly value: string; readonly unit: string; readonly detail?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="truncate text-xs text-muted-foreground">{label}</dt>
      <dd className="text-metric-md font-semibold tabular-nums">{value}<Unit>{unit}</Unit></dd>
      {detail ? <dd className="truncate text-xs text-muted-foreground" title={detail}>{detail}</dd> : null}
    </div>
  );
}

/** Alarms and work orders in the period, as their owners hold them now. */
export function MaintenancePanel({ siteId, alarms, orders, note }: {
  readonly siteId: string;
  readonly alarms: AlarmSummary | null;
  readonly orders: { opened: number; completed: number; stillOpen: number } | null;
  /** Why the counts may differ from an archive, or be short. */
  readonly note?: string;
}) {
  const severities = alarms ? SEVERITY_ORDER.filter((severity) => alarms.bySeverity[severity] > 0).map((severity) => `${SEVERITY_LABELS[severity]} ${alarms.bySeverity[severity]}`).join(' · ') : '';
  return (
    <Panel role="region" aria-label="告警与工单" className="break-inside-avoid">
      <PanelHeader
        title="告警与工单"
        badge={note ? <InfoTip>{note}</InfoTip> : undefined}
        action={<PanelLink to="/operations/alarms" search={{ site: siteId }}>告警</PanelLink>}
      />
      <div className="flex flex-1 flex-col gap-4 px-4 pt-3 pb-4">
        {alarms ? (
          <dl className="grid grid-cols-3 gap-3">
            <Count label="新告警" value={String(alarms.raised)} unit="条" detail={severities || undefined} />
            <Count label="已恢复" value={String(alarms.cleared)} unit="条" />
            <Count label="平均恢复" value={alarms.meanMinutesToClear === null ? '—' : formatDecimal(alarms.meanMinutesToClear, 0)} unit="分钟" />
          </dl>
        ) : <Skeleton className="h-12" />}
        {orders ? (
          <dl className="grid grid-cols-3 gap-3 border-t border-divider pt-3">
            <Count label="新建工单" value={String(orders.opened)} unit="张" />
            <Count label="完成" value={String(orders.completed)} unit="张" />
            <Count label="仍未结束" value={String(orders.stillOpen)} unit="张" />
          </dl>
        ) : <Skeleton className="h-12" />}
      </div>
    </Panel>
  );
}

/** What diagnosis found in the period, most frequent first. */
export function FindingsPanel({ siteId, findings, unavailable, note }: {
  readonly siteId: string;
  readonly findings: { count: number; byType: readonly { findingType: string; count: number }[] } | null;
  readonly unavailable?: boolean;
  readonly note?: string;
}) {
  // Findings whose rule this page does not know all read 其他结论, so they share one line.
  const byTitle = new Map<string, number>();
  for (const group of findings?.byType ?? []) {
    const title = ruleFor(group.findingType)?.title ?? '其他结论';
    byTitle.set(title, (byTitle.get(title) ?? 0) + group.count);
  }
  const titled = [...byTitle.entries()].sort(([, left], [, right]) => right - left);
  const shown = titled.slice(0, 4);
  const rest = titled.slice(4).reduce((sum, [, count]) => sum + count, 0);
  return (
    <Panel role="region" aria-label="诊断结论" className="break-inside-avoid">
      <PanelHeader
        title="诊断结论"
        caption={findings ? `共 ${formatDecimal(findings.count, 0)} 条` : undefined}
        badge={note ? <InfoTip>{note}</InfoTip> : undefined}
        action={<PanelLink to="/operations/diagnostics" search={{ site: siteId }}>故障诊断</PanelLink>}
      />
      {findings ? (
        findings.count === 0 ? <p className="grid flex-1 place-items-center px-4 py-8 text-sm text-muted-foreground">该时段未检出问题</p> : (
          <ul className="flex flex-col px-4 py-1.5 tabular-nums">
            {shown.map(([title, count]) => (
              <li key={title} className="flex items-baseline justify-between gap-3 border-b border-divider py-2 text-sm last:border-b-0">
                <span className="min-w-0 truncate">{title}</span>
                <span className="shrink-0 font-semibold">{formatDecimal(count, 0)}<Unit>条</Unit></span>
              </li>
            ))}
            {rest > 0 ? <li className="py-2 text-xs text-muted-foreground">另有 {formatDecimal(rest, 0)} 条其他结论</li> : null}
          </ul>
        )
      ) : unavailable ? <p className="px-4 py-8 text-sm text-muted-foreground">诊断结论暂时无法读取</p> : <div className="p-4"><Skeleton className="h-20" /></div>}
    </Panel>
  );
}

const REPORT_BALANCE_BADGE: Readonly<Record<string, { label: string; variant: 'success' | 'warning' | 'destructive' | 'outline'; className: string }>> = {
  BALANCED: { label: '● 平衡', variant: 'success', className: 'text-success-text' },
  UNMETERED_GAP: { label: '■ 未计量差额偏大', variant: 'warning', className: 'text-warning-text' },
  SUBMETER_EXCEEDS_MAIN: { label: '▲ 设备电表合计高于总电表', variant: 'destructive', className: 'text-destructive-text' },
  NO_MAIN_METER: { label: '○ 暂无空调总电表读数', variant: 'outline', className: 'text-muted-foreground' },
  SYNTHESIZED: { label: '○ 合成总计量', variant: 'outline', className: 'text-muted-foreground' },
};

const isFiniteNum = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined && Number.isFinite(value);

function formatReportEnergy(value: number): string {
  return Math.abs(value) >= 10_000
    ? `${formatDecimal(value / 1000, 2)} MWh`
    : `${formatDecimal(value, 1)} kWh`;
}

function formatSignedDiff(value: number): string {
  const zeroed = Math.abs(value) < 0.05 ? 0 : value;
  return `${zeroed > 0 ? '+' : ''}${formatReportEnergy(zeroed)}`;
}

function formatSignedRatio(ratio: number): string {
  const pct = ratio * 100;
  const zeroed = Math.abs(pct) < 0.05 ? 0 : pct;
  return `${zeroed > 0 ? '+' : ''}${formatDecimal(zeroed, 1)}%`;
}

/**
 * The archived month's layered efficiency, main-vs-submeter balance and operating conditions as one panel;
 * null when the snapshot has none of them.
 */
export function EfficiencyAndAnchorsPanel({
  layeredEfficiency,
  meterBalance,
  conditionAnchors,
}: {
  readonly layeredEfficiency?: ReportLayeredEfficiency;
  readonly meterBalance?: ReportMeterBalance;
  readonly conditionAnchors?: ReportConditionAnchors;
}) {
  const figures: { key: string; label: string; value: string; unit?: string; info: string }[] = [];

  if (isFiniteNum(layeredEfficiency?.chillerCOP)) {
    figures.push({ key: 'chillerCOP', label: '冷机 COP', value: formatDecimal(layeredEfficiency.chillerCOP, 2), info: '供冷量 ÷ 冷水机组用电' });
  }
  if (isFiniteNum(layeredEfficiency?.chilledPumpWTF)) {
    figures.push({ key: 'chilledPumpWTF', label: '冷冻泵输送系数', value: formatDecimal(layeredEfficiency.chilledPumpWTF, 1), info: '供冷量 ÷ 冷冻水泵用电' });
  }
  if (isFiniteNum(layeredEfficiency?.coolingPumpWTF)) {
    figures.push({ key: 'coolingPumpWTF', label: '冷却泵输送系数', value: formatDecimal(layeredEfficiency.coolingPumpWTF, 1), info: '供冷量 ÷ 冷却水泵用电' });
  }
  if (isFiniteNum(layeredEfficiency?.towerPowerShare)) {
    figures.push({ key: 'towerPowerShare', label: '冷却塔占比', value: formatDecimal(layeredEfficiency.towerPowerShare * 100, 1), unit: '%', info: '冷却塔用电 ÷ 整站空调用电' });
  }
  if (isFiniteNum(conditionAnchors?.meanWetBulbC)) {
    figures.push({
      key: 'meanWetBulbC',
      label: '平均湿球温度',
      value: formatDecimal(conditionAnchors.meanWetBulbC, 1),
      unit: '°C',
      info: isFiniteNum(conditionAnchors.meanDryBulbC) ? `平均干球 ${formatDecimal(conditionAnchors.meanDryBulbC, 1)} °C` : '室外运行条件',
    });
  } else if (isFiniteNum(conditionAnchors?.meanDryBulbC)) {
    figures.push({ key: 'meanDryBulbC', label: '平均干球温度', value: formatDecimal(conditionAnchors.meanDryBulbC, 1), unit: '°C', info: '室外运行条件' });
  }
  if (isFiniteNum(conditionAnchors?.meanLoadRatio)) {
    figures.push({ key: 'meanLoadRatio', label: '平均负荷率', value: formatDecimal(conditionAnchors.meanLoadRatio * 100, 1), unit: '%', info: '运行期间平均冷负荷率' });
  }
  if (isFiniteNum(conditionAnchors?.aiClosedLoopShare)) {
    figures.push({ key: 'aiClosedLoopShare', label: 'AI 自动控制运行时长占比', value: formatDecimal(conditionAnchors.aiClosedLoopShare * 100, 1), unit: '%', info: 'AI 自动控制时段占比' });
  }

  const hasMeterBalance = Boolean(
    meterBalance && (isFiniteNum(meterBalance.diffKWh) || isFiniteNum(meterBalance.siteKWh) || isFiniteNum(meterBalance.submeterSumKWh)),
  );

  if (figures.length === 0 && !hasMeterBalance) return null;

  const balanceMeta = REPORT_BALANCE_BADGE[meterBalance?.status ?? 'NO_MAIN_METER'] ?? REPORT_BALANCE_BADGE.NO_MAIN_METER;

  return (
    <Panel role="region" aria-label="能效分层与运行条件" className="break-inside-avoid">
      <PanelHeader title="能效分层与运行条件" caption="取自月结存档" />
      {figures.length > 0 ? (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 px-4 py-3 @3xl/main:grid-cols-4">
          {figures.map((item) => (
            <Fact key={item.key} label={item.label} info={item.info}>{item.value}{item.unit ? <Unit>{item.unit}</Unit> : null}</Fact>
          ))}
        </dl>
      ) : null}
      {hasMeterBalance && meterBalance ? (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-divider px-4 py-2.5 text-xs text-muted-foreground tabular-nums">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Badge variant={balanceMeta.variant}>{balanceMeta.label}</Badge>
            <span>
              总电表与设备电表差额{' '}
              <strong className={cn('font-medium', balanceMeta.className)}>
                {isFiniteNum(meterBalance.diffKWh) ? formatSignedDiff(meterBalance.diffKWh) : '—'}
                {isFiniteNum(meterBalance.imbalanceRatio) ? `（${formatSignedRatio(meterBalance.imbalanceRatio)}）` : ''}
              </strong>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {isFiniteNum(meterBalance.siteKWh) ? <span>空调总用电 <strong className="font-medium text-foreground">{formatReportEnergy(meterBalance.siteKWh)}</strong></span> : null}
            {isFiniteNum(meterBalance.submeterSumKWh) ? <span>设备电表合计 <strong className="font-medium text-foreground">{formatReportEnergy(meterBalance.submeterSumKWh)}</strong></span> : null}
          </div>
        </div>
      ) : null}
    </Panel>
  );
}

/** A panel's place while its figures load, the same height as the chart it waits for. */
export function PanelPlaceholder({ title }: { readonly title: string }) {
  return (
    <Panel role="status" aria-label={`正在加载${title}`}>
      <PanelHeader title={title} />
      <div className="flex flex-col gap-3 px-4 pt-3 pb-4">
        <Skeleton className="h-3.5 w-32" />
        <Skeleton className="h-52 w-full" />
        <Skeleton className="h-28 w-full" />
      </div>
    </Panel>
  );
}
