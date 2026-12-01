import type { ReactNode } from 'react';
import { Bar, CartesianGrid, Cell, ComposedChart, Line, XAxis, YAxis } from 'recharts';
import { Panel, PanelHeader, PanelLink } from '@/blocks/panel';
import { InfoTip } from '@/components/info-tip';
import { Badge } from '@/components/ui/badge';
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart';
import { DeltaBadge } from '@/components/ui/delta-badge';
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
export const NOT_ARCHIVED = '未存档，按当前记录现算';

/** A month or year total for the big-number strip: kWh up to six figures, MWh beyond, so the strip never overflows. */
export function energyFigure(value: number | null): { readonly value: string | null; readonly unit: string } {
  if (value === null) return { value: null, unit: 'kWh' };
  return value >= 1_000_000 ? { value: formatDecimal(value / 1000, 1), unit: 'MWh' } : { value: formatDecimal(value, 0), unit: 'kWh' };
}

const axisNumber = (value: number) => formatDecimal(value, 0);

/** A big number's one baseline: the change, then what it is compared with. */
export function Compare({ delta, invert, neutral, children }: {
  readonly delta?: number | null;
  readonly invert?: boolean;
  readonly neutral?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <span className="flex min-w-0 items-baseline gap-1.5 tabular-nums">
      {delta != null ? <DeltaBadge delta={delta} invert={invert} neutral={neutral} variant="text" showIcon={false} /> : null}
      <span className="truncate">{children}</span>
    </span>
  );
}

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
          <CartesianGrid vertical={false} />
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
            <CartesianGrid vertical={false} />
            <XAxis dataKey="label" scale="band" tickLine={false} axisLine={false} tickMargin={8} minTickGap={12} />
            <YAxis tickLine={false} axisLine={false} width={56} domain={['auto', 'auto']} />
            <ChartTooltip content={<ChartTooltipContent indicator="dot" />} />
            <Line dataKey="cop" stroke="var(--color-cop)" strokeWidth={2} dot={{ r: 2.5, strokeWidth: 0, fill: 'var(--color-cop)' }} connectNulls isAnimationActive={false} />
          </ComposedChart>
        </ChartContainer>
      ) : (
        <p className="grid h-28 place-items-center text-xs text-muted-foreground">没有能效数据</p>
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
            另有跨缺口电量 {formatDecimal(crossGapKWh, 1)} kWh
            <InfoTip>{crossGapInfo}</InfoTip>
          </p>
        ) : null}
        <EnergyTrend rows={rows} unitLabel={unitLabel} emptyText={emptyText} />
      </div>
    </Panel>
  );
}

export interface PeriodLine {
  readonly code: string;
  readonly energyKWh: number;
  readonly cost: number;
  readonly rate: number;
}

const headCell = 'h-9 border-b border-divider px-4 text-xs font-medium whitespace-nowrap text-muted-foreground';
const bodyCell = 'border-b border-divider px-4 py-2.5';

function ShareBar({ value, total, color }: { readonly value: number; readonly total: number; readonly color: string }) {
  const share = total > 0 ? value / total : 0;
  return (
    <span className="flex items-center gap-2">
      <span className="h-1.5 w-24 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <span className="block h-full rounded-full" style={{ width: `${share * 100}%`, background: color }} />
      </span>
      <span className="w-12 text-xs text-muted-foreground tabular-nums">{total > 0 ? `${formatDecimal(share * 100, 1)}%` : '—'}</span>
    </span>
  );
}

/** Energy cost by time-of-use period, then the demand charges, then the total. */
export function CostTable({ periods, charges, chargesNote, energyKWh }: {
  readonly periods: readonly PeriodLine[];
  readonly charges: readonly DemandCharge[] | null;
  readonly chargesNote?: string;
  readonly energyKWh: number;
}) {
  const demandCost = charges?.reduce((sum, charge) => sum + (charge.charge ?? 0), 0) ?? 0;
  const total = periods.reduce((sum, period) => sum + period.cost, 0) + demandCost;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-xl text-sm" aria-label="电费构成">
        <thead>
          <tr>
            <th className={cn(headCell, 'text-left')}>项目</th>
            <th className={cn(headCell, 'text-right')}>电量 / 需量</th>
            <th className={cn(headCell, 'text-right')}>单价</th>
            <th className={cn(headCell, 'text-left')}>占比</th>
            <th className={cn(headCell, 'text-right')}>电费</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {periods.map((period) => {
            const knownCode = isOneOf(PERIOD_ORDER, period.code) ? period.code : null;
            const color = knownCode ? PERIOD_COLOR[knownCode] : 'var(--muted-foreground)';
            const label = knownCode ? PERIOD_LABEL[knownCode] : '其他';
            return (
              <tr key={period.code}>
                <td className={bodyCell}><span className="flex items-center gap-2 whitespace-nowrap"><span className="size-2 rounded-sm" style={{ background: color }} aria-hidden="true" />{label}时段电度电费</span></td>
                <td className={cn(bodyCell, 'text-right whitespace-nowrap')}>{formatDecimal(period.energyKWh, 0)} kWh</td>
                <td className={cn(bodyCell, 'text-right whitespace-nowrap')}>{formatDecimal(period.rate, 2)} 元/kWh</td>
                <td className={bodyCell}><ShareBar value={period.cost} total={total} color={color} /></td>
                <td className={cn(bodyCell, 'text-right font-medium whitespace-nowrap')}>¥{formatDecimal(period.cost, 0)}</td>
              </tr>
            );
          })}
          {(charges ?? []).map((charge) => (
            <tr key={charge.code}>
              <td className={bodyCell}>
                <span className="flex items-center gap-2 whitespace-nowrap">
                  <span className="size-2 rounded-sm bg-foreground/60" aria-hidden="true" />
                  需量电费（{PERIOD_LABEL[charge.code]}段）
                  {chargesNote ? <InfoTip>{chargesNote}</InfoTip> : null}
                </span>
              </td>
              <td className={cn(bodyCell, 'text-right whitespace-nowrap')}>{charge.peak ? `${formatDecimal(charge.peak.demandKW, 1)} kW` : '—'}</td>
              <td className={cn(bodyCell, 'text-right whitespace-nowrap')}>{formatDecimal(charge.ratePerKW, 0)} 元/kW</td>
              <td className={bodyCell}>{charge.charge ? <ShareBar value={charge.charge} total={total} color="var(--foreground)" /> : <span className="text-muted-foreground">—</span>}</td>
              <td className={cn(bodyCell, 'text-right font-medium whitespace-nowrap')}>{charge.charge === null ? '—' : `¥${formatDecimal(charge.charge, 0)}`}</td>
            </tr>
          ))}
          <tr className="font-semibold">
            <td className="px-4 py-3">合计</td>
            <td className="px-4 py-3 text-right whitespace-nowrap">{energyText(energyKWh)}</td>
            <td className="px-4 py-3 text-right text-xs font-normal whitespace-nowrap text-muted-foreground">均价 {energyKWh > 0 ? formatDecimal(total / energyKWh, 3) : '—'} 元/kWh</td>
            <td className="px-4 py-3" />
            <td className="px-4 py-3 text-right whitespace-nowrap">¥{formatDecimal(total, 0)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** The cost panel: the table (or why there is none), then any bills the utility has confirmed. */
export function CostPanel({ caption, siteId, children, bills }: {
  readonly caption: ReactNode;
  readonly siteId: string;
  readonly children: ReactNode;
  readonly bills?: ReactNode;
}) {
  return (
    <Panel role="region" aria-label="电费构成" className="break-inside-avoid">
      <PanelHeader title="电费构成" caption={caption} action={<PanelLink to="/energy-analysis/billing" search={{ site: siteId }}>电费结算</PanelLink>} />
      {children}
      {bills}
    </Panel>
  );
}

/** Why a cost panel has no table. */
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

/** The month's verified savings beside the energy chart: the money first, the energy and rate under it. */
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
      <PanelHeader title="节能成效" caption={note} action={<PanelLink to="/energy-analysis/savings" search={{ site: siteId }}>节能项目</PanelLink>} />
      <div className="flex flex-1 flex-col gap-4 px-4 pt-3 pb-4">
        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            节省电费
            <InfoTip>对比没做措施时的预计用电（按实际供冷量与气候调整）；{totals ? costBasis(totals) : '按分时电价计算'}</InfoTip>
          </span>
          {totals === null ? <Skeleton className="h-8 w-32" /> : (
            <span className="text-metric-lg font-semibold tabular-nums">{verified ? `¥${formatDecimal(totals.avoidedCost, 0)}` : '—'}</span>
          )}
          {totals === undefined ? <span className="text-xs text-muted-foreground">节能统计暂时读不到</span> : totals && !verified ? <span className="text-xs text-muted-foreground">这段时间没有统计结果</span> : null}
        </div>
        <dl className="flex flex-wrap gap-x-6 gap-y-3 border-t border-divider pt-3">
          <Fact label="节电量">{verified ? <>{formatDecimal(totals.avoidedKWh, 0)}<Unit>kWh</Unit></> : '—'}</Fact>
          <Fact label="节电率" info="节电量 ÷（冷站同期用电 + 节电量）">{rate === null ? '—' : <>{formatDecimal(rate * 100, 1)}<Unit>%</Unit></>}</Fact>
          <Fact label="统计天数">{totals ? <>{totals.days}<Unit>天</Unit></> : '—'}</Fact>
        </dl>
        {footer ? <div className="mt-auto border-t border-divider pt-3 text-xs leading-5 text-muted-foreground">{footer}</div> : null}
      </div>
    </Panel>
  );
}

function Count({ label, value, unit, detail }: { readonly label: string; readonly value: string; readonly unit: string; readonly detail?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-metric-md font-semibold tabular-nums">{value}<Unit>{unit}</Unit></dd>
      {detail ? <dd className="truncate text-xs text-muted-foreground" title={detail}>{detail}</dd> : null}
    </div>
  );
}

function OperationsGroup({ title, note, link, children }: { readonly title: string; readonly note?: string; readonly link: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 px-4 py-3">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold">
        {title}
        {note ? <InfoTip>{note}</InfoTip> : null}
        <span className="ml-auto font-normal">{link}</span>
      </h3>
      <dl className="grid grid-cols-3 gap-3">{children}</dl>
    </div>
  );
}

/** Alarms and work orders as their owners hold them now; findings from the report's own source. */
export function OperationsPanel({ siteId, alarms, orders, findings, findingsUnavailable, liveNote, truncated }: {
  readonly siteId: string;
  readonly alarms: AlarmSummary | null;
  readonly orders: { opened: number; completed: number; stillOpen: number } | null;
  readonly findings: { count: number; byType: readonly { findingType: string; count: number }[] } | null;
  readonly findingsUnavailable?: boolean;
  /** Set on an archived report: alarms and work orders were not archived with it. */
  readonly liveNote?: string;
  /** The alarm read hit its limit, so the count may be short. */
  readonly truncated?: boolean;
}) {
  const severities = alarms ? SEVERITY_ORDER.filter((severity) => alarms.bySeverity[severity] > 0).map((severity) => `${SEVERITY_LABELS[severity]} ${alarms.bySeverity[severity]}`).join(' · ') : '';
  return (
    <Panel role="region" aria-label="运行与维护" className="break-inside-avoid">
      <PanelHeader title="运行与维护" caption="这段时间发生的告警、工单与诊断结论" />
      <div className="grid grid-cols-1 divide-y divide-divider @3xl/main:grid-cols-3 @3xl/main:divide-x @3xl/main:divide-y-0">
        <OperationsGroup title="告警" note={[liveNote, truncated ? '告警超过读取上限，统计可能不全' : null].filter(Boolean).join('；') || undefined} link={<PanelLink to="/operations/alarms" search={{ site: siteId }}>告警</PanelLink>}>
          {alarms ? (
            <>
              <Count label="新发生" value={String(alarms.raised)} unit="条" detail={severities || undefined} />
              <Count label="已恢复" value={String(alarms.cleared)} unit="条" />
              <Count label="平均恢复" value={alarms.meanMinutesToClear === null ? '—' : formatDecimal(alarms.meanMinutesToClear, 0)} unit="分钟" />
            </>
          ) : <Skeleton className="col-span-3 h-12" />}
        </OperationsGroup>
        <OperationsGroup title="工单" note={liveNote} link={<PanelLink to="/operations/work-center" search={{ site: siteId }}>工单</PanelLink>}>
          {orders ? (
            <>
              <Count label="新建" value={String(orders.opened)} unit="张" />
              <Count label="完成" value={String(orders.completed)} unit="张" />
              <Count label="仍未结束" value={String(orders.stillOpen)} unit="张" />
            </>
          ) : <Skeleton className="col-span-3 h-12" />}
        </OperationsGroup>
        <OperationsGroup title="诊断结论" link={<PanelLink to="/operations/diagnostics" search={{ site: siteId }}>故障诊断</PanelLink>}>
          {findings ? (
            <>
              <Count label="检出问题" value={String(findings.count)} unit="条" />
              {findings.byType.slice(0, 2).map((group) => (
                <Count key={group.findingType} label={ruleFor(group.findingType)?.title ?? '其他结论'} value={String(group.count)} unit="条" />
              ))}
            </>
          ) : findingsUnavailable ? <p className="col-span-3 text-sm text-muted-foreground">诊断结论暂时读不到</p> : <Skeleton className="col-span-3 h-12" />}
        </OperationsGroup>
      </div>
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
    figures.push({ key: 'aiClosedLoopShare', label: 'AI 闭环运行时长占比', value: formatDecimal(conditionAnchors.aiClosedLoopShare * 100, 1), unit: '%', info: 'AI 闭环控制时段占比' });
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
