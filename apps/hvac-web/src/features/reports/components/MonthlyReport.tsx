import { useQuery } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { Archive, RefreshCw } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { Panel, PanelHeader, PanelLink } from '@/blocks/panel';
import { PageMeta } from '@/blocks/page-header';
import { MainWithAside, PageSkeleton, type PageSkeletonProps } from '@/components/hvac/page-skeleton';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { METER_SCOPE_LABEL } from '@/features/billing/billing-model';
import { siteUtilityBillsQuery } from '@/features/billing/query';
import { DataGapBanner } from '@/features/data-gaps/DataGapBanner';
import { siteFindingsQuery } from '@/features/diagnostics/query';
import { copUnavailableText, relativeChange, sanitizeReportedCop, summaryCostBuckets } from '@/features/energy-analysis/consumption/model';
import { measuresQuery, summaryQuery } from '@/features/savings/query';
import { monthToDate, STATUS_LABEL } from '@/features/savings/savings-model';
import { demandCharges, sumCosts, type DemandCharge } from '@/features/tariff/tariff-model';
import { formatDecimal } from '@/lib/operator-format';
import { wallTime } from '@/lib/site-time';
import { monthlySnapshotQuery, useMonthDemand, useMonthEnergy, useMonthOperations, useSiteTariff } from '../query';
import {
  alarmSummary, findingSummary, monthCalendar, snapshotDays, snapshotPeak, summarySentence, workOrderSummary,
  type ReportWindow, type StoredReport, type SummaryFigures,
} from '../report-model';
import { MonthHeatmap } from './MonthHeatmap';
import {
  CopTrendPanel,
  CostBreakdown,
  CostMissing,
  CostPanel,
  EfficiencyAndAnchorsPanel,
  energyFigure,
  energyText,
  FindingsPanel,
  MaintenancePanel,
  NOT_ARCHIVED,
  ReportFootnote,
  type ReportHeader,
  SavingsPanel,
  type TrendRow,
} from './ReportParts';
import { HeroFact, SummaryHero, type ComparisonRow, type HeroFigure } from './SummaryHero';

const siteRoute = getRouteApi('/_app/_site');

export function periodRange(span: ReportWindow, timeZone: string) {
  const range = new Intl.DateTimeFormat('zh-CN', { timeZone, month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const offset = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' }).formatToParts(span.from).find((part) => part.type === 'timeZoneName')?.value.replace('GMT', 'UTC') ?? timeZone;
  return { range, text: `统计期间 ${range.format(span.from)} 至 ${range.format(span.to)} · 站点时间 ${offset === 'UTC' ? 'UTC+0' : offset}` };
}

const monthNumberOf = (month: string) => Number(month.slice(5, 7));
const previousMonthOf = (month: string) => {
  const [year, number] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, number - 2, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
};
const peakCaption = (peak: { label: string; electricityKWh: number } | null, metered: string) => [peak ? `最多 ${peak.label} · ${formatDecimal(peak.electricityKWh, 0)} kWh` : null, metered].filter(Boolean).join(' · ');

function usePeakDemand(demand: readonly { start: string; demandKW: number; complete: boolean }[] | undefined) {
  return useMemo(() => {
    let peak: { at: string; demandKW: number } | null = null;
    for (const hour of demand ?? []) if (hour.complete && (!peak || hour.demandKW > peak.demandKW)) peak = { at: hour.start, demandKW: hour.demandKW };
    return peak;
  }, [demand]);
}

function useCharges(span: ReportWindow, demand: Parameters<typeof demandCharges>[0] | undefined): readonly DemandCharge[] | null {
  const { site } = siteRoute.useRouteContext();
  const tariff = useSiteTariff();
  return useMemo(
    () => (tariff.data && demand ? demandCharges(demand, tariff.data, site.timezone, span.from) : null),
    [tariff.data, demand, site.timezone, span.from],
  );
}

/** The hero's figures and comparison rows from one set of current / previous totals. */
function heroParts(figures: SummaryFigures, costLabel: string, costMissing: string, copMissing: string) {
  const against = figures.previousLabel;
  const baseline = (value: number | null, text: string) => (against === null || value === null ? undefined : `${against} ${text}`);
  const heroFigures: HeroFigure[] = [
    {
      key: 'cost',
      label: costLabel,
      value: figures.costCNY.current === null ? null : `¥${formatDecimal(figures.costCNY.current, 0)}`,
      missingReason: costMissing,
      delta: against ? relativeChange(figures.costCNY.current, figures.costCNY.previous) : null,
      invert: true,
      baseline: baseline(figures.costCNY.previous, `¥${formatDecimal(figures.costCNY.previous ?? 0, 0)}`),
      info: '按每段用电所在时段当时生效的分时电价计算，不含需量电费；正式电费以供电局结算为准',
    },
    {
      key: 'electricity',
      label: '空调用电',
      ...energyFigure(figures.electricityKWh.current),
      missingReason: '无计量数据',
      delta: against ? relativeChange(figures.electricityKWh.current, figures.electricityKWh.previous) : null,
      invert: true,
      baseline: baseline(figures.electricityKWh.previous, energyText(figures.electricityKWh.previous)),
    },
    {
      key: 'cop',
      label: '综合能效 COP',
      value: figures.cop.current === null ? null : formatDecimal(figures.cop.current, 2),
      missingReason: copMissing,
      delta: against ? relativeChange(figures.cop.current, figures.cop.previous) : null,
      baseline: baseline(figures.cop.previous, formatDecimal(figures.cop.previous ?? 0, 2)),
      info: '供冷量 ÷ 空调用电；冷机待机、低负荷或读数超出合理范围时不计算',
    },
  ];
  const hasPrevious = against !== null && [figures.electricityKWh.previous, figures.coolingKWh.previous, figures.costCNY.previous].some((value) => value !== null);
  const comparisons: ComparisonRow[] | null = hasPrevious ? [
    { key: 'cost', label: '电费', current: figures.costCNY.current, previous: figures.costCNY.previous, text: figures.costCNY.current === null ? '—' : `¥${formatDecimal(figures.costCNY.current, 0)}` },
    { key: 'electricity', label: '用电', current: figures.electricityKWh.current, previous: figures.electricityKWh.previous, text: energyText(figures.electricityKWh.current) },
    { key: 'cooling', label: '供冷', current: figures.coolingKWh.current, previous: figures.coolingKWh.previous, text: energyText(figures.coolingKWh.current) },
    { key: 'cop', label: '能效', current: figures.cop.current, previous: figures.cop.previous, text: figures.cop.current === null ? '—' : formatDecimal(figures.cop.current, 2) },
  ] : null;
  return { heroFigures, comparisons, sentence: summarySentence(figures) };
}

/** The month's layout, shared by archived and live months: hero, calendar with cost and savings beside it, then the rest. */
function MonthLayout({ header, meta, status, banner, hero, heatmap, cost, savings, details, footnote }: {
  readonly header: ReportHeader;
  readonly meta: ReactNode;
  readonly status?: PageSkeletonProps['status'];
  readonly banner?: ReactNode;
  readonly hero: ReactNode;
  readonly heatmap: ReactNode;
  readonly cost: ReactNode;
  readonly savings: ReactNode;
  readonly details: ReactNode;
  readonly footnote: ReactNode;
}) {
  return (
    <PageSkeleton
      header={{ ...header, meta }}
      {...(status ? { status } : {})}
      main={<div className="flex flex-col gap-4">{banner}{hero}</div>}
      breakdown={<MainWithAside asideFrom="5xl" main={heatmap} aside={<>{cost}{savings}</>} aria-label="电费与节能" />}
      detail={<div className="flex flex-col gap-4">{details}<ReportFootnote>{footnote}</ReportFootnote></div>}
    />
  );
}

/** Three panels in a row under the calendar: efficiency, alarms and work orders, findings. */
function DetailRow({ children }: { readonly children: ReactNode }) {
  return <div className="grid grid-cols-1 gap-4 @4xl/main:grid-cols-3 *:data-[slot=panel]:h-full">{children}</div>;
}

/** The month's layout while its figures load, so nothing moves when they arrive. */
export function MonthLoading({ header }: { readonly header: ReportHeader }) {
  return (
    <PageSkeleton
      header={{ ...header, meta: <PageMeta>读取中</PageMeta> }}
      main={(
        <Panel role="status" aria-label="正在加载报告">
          <div className="flex flex-col gap-4 px-6 pt-5 pb-6">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-7 w-3/5" />
            <div className="grid grid-cols-3 gap-5"><Skeleton className="h-14" /><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
          </div>
        </Panel>
      )}
      breakdown={<Skeleton className="h-96 rounded-xl" />}
    />
  );
}

function ConfirmedUtilityBills({ siteId, month }: { readonly siteId: string; readonly month: string }) {
  const confirmedBills = useQuery(siteUtilityBillsQuery(siteId, { billingMonth: month, status: 'CONFIRMED' }));
  if (!confirmedBills.data || confirmedBills.data.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 border-t border-divider bg-muted/40 px-4 py-3 text-xs">
      <span className="font-semibold text-foreground">供电局结算电费单 · 已确认归档</span>
      {confirmedBills.data.map((bill) => (
        <div key={bill.id} className="flex flex-col gap-1 tabular-nums">
          <span className="font-medium text-foreground">
            {METER_SCOPE_LABEL[bill.meterScope]} · 抄表 {bill.readingStartDate} 至 {bill.readingEndDate}
            {bill.invoiceNo ? ` · 单据号 ${bill.invoiceNo}` : ''}
          </span>
          <span className="text-muted-foreground">
            抄表电量 {formatDecimal(bill.billedEnergyKwh, 2)} kWh · 电度 ¥{formatDecimal(bill.energyChargeCny, 2)} · 基本 ¥{formatDecimal(bill.basicChargeCny, 2)} · 力调 {bill.powerFactorAdjustmentCny < 0 ? `-¥${formatDecimal(Math.abs(bill.powerFactorAdjustmentCny), 2)}` : `¥${formatDecimal(bill.powerFactorAdjustmentCny, 2)}`}
          </span>
          <span className="flex items-baseline justify-between gap-3">
            <span className="text-sm font-semibold text-foreground">应收总电费 ¥{formatDecimal(bill.totalPayableCny, 2)}</span>
            <Link to="/energy-analysis/billing" search={{ site: siteId, view: 'bills', month, inspect: bill.id }} className="font-medium text-primary hover:underline print:hidden">核对详情</Link>
          </span>
        </div>
      ))}
    </div>
  );
}

/** A closed month reads from its snapshot when it has one; otherwise it is built from the records. */
export function MonthlyReport({ month, span, header }: { readonly month: string; readonly span: ReportWindow; readonly header: ReportHeader }) {
  const { site } = siteRoute.useRouteContext();
  const snapshot = useQuery({ ...monthlySnapshotQuery(site.id, month), enabled: span.complete });
  if (span.complete && snapshot.isPending) return <MonthLoading header={header} />;
  if (snapshot.data) return <ArchivedMonthlyReport stored={snapshot.data} span={span} header={header} />;
  return <LiveMonthlyReport month={month} span={span} header={header} archiveUnavailable={snapshot.isError} />;
}

function ArchivedMonthlyReport({ stored, span, header }: { readonly stored: StoredReport; readonly span: ReportWindow; readonly header: ReportHeader }) {
  const { site } = siteRoute.useRouteContext();
  const report = stored.report;
  const previousMonth = previousMonthOf(report.month);
  const previous = useQuery(monthlySnapshotQuery(site.id, previousMonth));
  const { meter, demand } = useMonthDemand(report.month, span);
  const { alarms, workOrders } = useMonthOperations(report.month, span);
  const charges = useCharges(span, demand.data);
  const peakDemand = usePeakDemand(demand.data);

  const { range } = periodRange(span, site.timezone);
  const generated = new Intl.DateTimeFormat('zh-CN', { timeZone: site.timezone, month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(stored.generatedAt));
  const before = previous.data?.report ?? null;
  const copEval = sanitizeReportedCop(report.cop, report.coolingKWh, report.electricityKWh);
  const rows: TrendRow[] = snapshotDays(report).map((row) => ({ ...row, cop: sanitizeReportedCop(row.cop).cop }));
  const costMissing = report.energyCostStatus === 'NO_TARIFF' ? '站点未配置购电电价' : '月内部分时段无电价';
  const periods = report.tariffPeriods.map((period) => ({ code: period.code, energyKWh: period.electricityKWh, cost: period.costCNY, rate: period.electricityKWh > 0 ? period.costCNY / period.electricityKWh : 0 }));
  const demandCost = charges?.reduce((sum, charge) => sum + (charge.charge ?? 0), 0) ?? 0;
  const monthNumber = monthNumberOf(report.month);
  const { heroFigures, comparisons, sentence } = heroParts({
    costCNY: { current: report.energyCostCNY, previous: before?.energyCostCNY ?? null },
    electricityKWh: { current: report.electricityKWh, previous: before?.electricityKWh ?? null },
    coolingKWh: { current: report.coolingKWh, previous: before?.coolingKWh ?? null },
    cop: { current: copEval.cop, previous: before ? sanitizeReportedCop(before.cop, before.coolingKWh, before.electricityKWh).cop : null },
    previousLabel: before ? `${monthNumberOf(previousMonth)} 月` : null,
  }, '电度电费', `${costMissing}，未计`, copUnavailableText(copEval.unavailableReason));
  const calendar = monthCalendar(report.month, rows);

  return (
    <MonthLayout
      header={header}
      meta={<PageMeta icon={<Archive aria-hidden="true" />}>已存档 · 第 {stored.version} 版</PageMeta>}
      hero={(
        <SummaryHero
          kicker={`${monthNumber} 月小结`}
          sentence={sentence}
          figures={heroFigures}
          comparisonTitle={before ? `与 ${monthNumberOf(previousMonth)} 月对比` : '与上月对比'}
          comparisons={comparisons}
          comparisonEmpty={previous.isPending ? '读取上月存档…' : previous.isError ? '上月存档暂不可用，无法对比' : '上月未存档，无法对比'}
          footer={(
            <>
              <HeroFact label="供冷量" {...energyFigure(report.coolingKWh)} />
              <HeroFact label="日均用电" {...energyFigure(report.daysWithData ? report.electricityKWh / report.daysWithData : null)} />
              <HeroFact label="最大需量" value={peakDemand ? formatDecimal(peakDemand.demandKW, 1) : null} unit={peakDemand ? `kW · ${range.format(new Date(peakDemand.at))}` : undefined} missingReason={meter ? '统计未满 15 分钟' : '未配置总电表'} />
            </>
          )}
        />
      )}
      heatmap={(
        <MonthHeatmap
          monthNumber={monthNumber}
          leading={calendar.leading}
          days={calendar.days}
          caption={peakCaption(snapshotPeak(report), `${report.daysWithData} / ${report.daysInMonth} 天有计量`)}
          action={<PanelLink to="/energy-analysis/consumption" search={{ site: site.id }}>能耗分析</PanelLink>}
        />
      )}
      cost={(
        <CostPanel siteId={site.id} caption="取自存档" bills={<ConfirmedUtilityBills siteId={site.id} month={report.month} />}>
          {report.energyCostCNY !== null ? (
            <CostBreakdown periods={periods} charges={charges} chargesNote={`需量电费${NOT_ARCHIVED}`} energyKWh={report.electricityKWh} />
          ) : (
            <CostMissing>{costMissing}，存档未计电费{demandCost ? `；需量电费按当前记录计算 ${formatDecimal(demandCost, 0)} 元` : ''}。</CostMissing>
          )}
        </CostPanel>
      )}
      savings={<SavingsPanel siteId={site.id} totals={report.savings} note={`取自存档 · 本月 ${report.daysInMonth} 天`} />}
      details={(
        <>
          <EfficiencyAndAnchorsPanel layeredEfficiency={report.layeredEfficiency} meterBalance={report.meterBalance} conditionAnchors={report.conditionAnchors} />
          <DetailRow>
            <CopTrendPanel rows={rows} />
            <MaintenancePanel
              siteId={site.id}
              alarms={alarms.data ? alarmSummary(alarms.data.alarms, span.from, span.to) : null}
              orders={workOrders.data ? workOrderSummary(workOrders.data, span.from, span.to) : null}
              note={[NOT_ARCHIVED, alarms.data && !alarms.data.complete ? '告警超过读取上限，统计可能不全' : null].filter(Boolean).join('；')}
            />
            <FindingsPanel siteId={site.id} findings={report.findings} />
          </DetailRow>
        </>
      )}
      footnote={<>生成于 {generated} · 用能、能效、电度电费、节能与诊断取自月结存档，之后数据再变化也不会改变；需量、告警与工单{NOT_ARCHIVED}{meter ? '' : '（站点未配置总电表，无需量数据）'}{(report.crossGapElectricityKWh ?? 0) > 0 ? `；空调用电含中断后补计电量 ${formatDecimal(report.crossGapElectricityKWh!, 1)} kWh` : ''}。正式电费以供电局结算为准。</>}
    />
  );
}

/** The month's verified savings, and which measures were in verification during it. */
function LiveSavings({ siteId, month, span, timeZone }: { readonly siteId: string; readonly month: string; readonly span: ReportWindow; readonly timeZone: string }) {
  // Verified days are Site-local dates: the whole month once it is over, through today while it runs.
  const to = span.complete ? `${month}-${String(span.days).padStart(2, '0')}` : monthToDate(span.to, timeZone).to;
  const summary = useQuery(summaryQuery(siteId, `${month}-01`, to));
  const measures = useQuery(measuresQuery(siteId));
  const pending = summary.isPending || measures.isPending;
  const failed = summary.isError || measures.isError;
  const active = (measures.data ?? []).filter((measure) => measure.implementedAt !== null
    && Date.parse(measure.implementedAt) < span.to.getTime() && (measure.endedAt === null || Date.parse(measure.endedAt) > span.from.getTime()));
  return (
    <SavingsPanel
      siteId={siteId}
      totals={pending ? null : failed ? undefined : summary.data.totals}
      note={span.complete ? `本月 ${span.days} 天` : '每天 02:00 统计前一天'}
      footer={pending || failed ? undefined : active.length === 0 ? '本月无实施中的节能措施。' : (
        <ul className="flex flex-col gap-1">
          {active.map((measure) => (
            <li key={measure.id} className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-foreground" title={measure.name}>{measure.name}</span>
              <span className="shrink-0">{measure.baseline?.trusted ? STATUS_LABEL[measure.status] : '对比基线不可靠，未统计'}</span>
            </li>
          ))}
        </ul>
      )}
    />
  );
}

function LiveMonthlyReport({ month, span, header, archiveUnavailable }: { readonly month: string; readonly span: ReportWindow; readonly header: ReportHeader; readonly archiveUnavailable: boolean }) {
  const { site } = siteRoute.useRouteContext();
  const timeZone = site.timezone;
  const energy = useMonthEnergy(month, span);
  const { meter, demand } = useMonthDemand(month, span);
  const { alarms, workOrders } = useMonthOperations(month, span);
  const findings = useQuery(siteFindingsQuery(site.id));
  const tariff = useSiteTariff();
  const charges = useCharges(span, demand.data);
  const peakDemand = usePeakDemand(demand.data);
  const costs = useMemo(
    () => (energy.data ? { current: sumCosts(summaryCostBuckets(energy.data.current)), previous: sumCosts(summaryCostBuckets(energy.data.previous)) } : null),
    [energy.data],
  );

  const meta: ReactNode = !span.complete
    ? <PageMeta dot="live">本月进行中 · 统计至当前</PageMeta>
    : <PageMeta dot="warning">{archiveUnavailable ? '存档暂时无法读取' : '未存档'} · 按当前记录计算</PageMeta>;

  if (energy.isPending) return <MonthLoading header={header} />;
  if (energy.isError || !energy.data || !costs) {
    return (
      <PageSkeleton
        header={{ ...header, meta }}
        main={(
          <Panel role="region" aria-label="小结">
            <PanelHeader title="小结" />
            <div className="flex h-80 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
              报告所需的能耗数据暂时无法读取
              <Button type="button" variant="outline" size="sm" onClick={() => void energy.refetch()}><RefreshCw data-icon="inline-start" aria-hidden="true" />重试</Button>
            </div>
          </Panel>
        )}
      />
    );
  }

  const { current, previous } = energy.data;
  const cost = costs.current;
  const hasIncompleteTelemetry = current.missingMeters.length > 0 || current.incompleteBuckets > 0;
  const days = current.rows.filter((row) => row.electricityKWh !== null);
  const emptyMonth = days.length === 0 && current.electricityKWh === null && current.coolingKWh === null;
  // As the archive does: a month with electricity no Tariff period covers has no energy cost.
  const priced = cost.unpricedKWh === 0 && cost.energyKWh > 0;
  const previousPriced = costs.previous.unpricedKWh === 0 && costs.previous.energyKWh > 0;
  const costMissing = cost.energyKWh > 0 && cost.unpricedKWh >= cost.energyKWh ? '站点未配置购电电价' : '月内部分时段无电价';
  // Every day of the month, so days without metering show as gaps.
  const byLabel = new Map(current.rows.map((row) => [row.label.split(' ')[0], row]));
  const monthNumber = monthNumberOf(month);
  const rows: TrendRow[] = Array.from({ length: span.days }, (_, index) => {
    const label = `${monthNumber}/${index + 1}`;
    const row = byLabel.get(label);
    return {
      label,
      electricityKWh: row?.electricityKWh == null ? null : Math.round(row.electricityKWh),
      cop: row?.cop != null && Number.isFinite(row.cop) ? Number(row.cop.toFixed(2)) : null,
    };
  });
  // The busiest day is named only when the calendar shows it.
  const peak = current.peak && rows.some((row) => row.label === current.peak!.label.split(' ')[0])
    ? { label: current.peak.label, electricityKWh: current.peak.electricityKWh! }
    : null;
  const { range } = periodRange(span, timeZone);
  const periods = priced
    ? cost.byPeriod.map((usage) => ({ code: usage.code, energyKWh: usage.energyKWh, cost: usage.cost, rate: usage.energyKWh > 0 ? usage.cost / usage.energyKWh : 0 }))
    : [];
  const status: PageSkeletonProps['status'] = emptyMonth
    ? { tone: 'info', text: '所选月份暂无计量数据，待冷站表计读数接入后自动汇总' }
    : hasIncompleteTelemetry
      ? { tone: 'minor', text: current.missingMeters.length > 0 ? `缺 ${current.missingMeters.join('、')} 读数，空调用电不含缺失设备，能效可能偏高` : `有 ${current.incompleteBuckets} 天读数不完整，能效可能偏高` }
      : current.excludedIntervals > 0
        ? { tone: 'info', text: `缺 ${current.excludedIntervals} 段数据：电表读数可疑或无效的时段不计入` }
        : undefined;
  const hasPrevious = previous.electricityKWh !== null || previous.coolingKWh !== null;
  const { heroFigures, comparisons, sentence } = heroParts({
    costCNY: { current: priced ? cost.total : null, previous: previousPriced ? costs.previous.total : null },
    electricityKWh: { current: current.electricityKWh, previous: previous.electricityKWh },
    coolingKWh: { current: current.coolingKWh, previous: previous.coolingKWh },
    cop: { current: current.cop, previous: previous.cop },
    previousLabel: hasPrevious ? (span.complete ? `${monthNumberOf(previousMonthOf(month))} 月` : '上月同期') : null,
  }, '电度电费（估算）', `${costMissing}，未计`, copUnavailableText(current.copUnavailableReason, current.missingMeters));
  const calendar = monthCalendar(month, rows);
  const today = wallTime(span.to, timeZone);

  return (
    <MonthLayout
      header={header}
      meta={meta}
      status={status}
      banner={span.complete ? null : <DataGapBanner siteId={site.id} timeZone={timeZone} />}
      hero={(
        <SummaryHero
          kicker={span.complete ? `${monthNumber} 月小结` : `${monthNumber} 月到目前`}
          sentence={sentence}
          figures={heroFigures}
          comparisonTitle={span.complete ? `与 ${monthNumberOf(previousMonthOf(month))} 月对比` : '与上月同期对比'}
          comparisons={comparisons}
          comparisonEmpty="上月无数据，无法对比"
          footer={(
            <>
              <HeroFact label="供冷量" {...energyFigure(current.coolingKWh)} />
              <HeroFact label="日均用电" {...energyFigure(days.length ? (current.electricityKWh ?? 0) / days.length : null)} />
              <HeroFact label="最大需量" value={peakDemand ? formatDecimal(peakDemand.demandKW, 1) : null} unit={peakDemand ? `kW · ${range.format(new Date(peakDemand.at))}` : undefined} missingReason={meter ? '统计未满 15 分钟' : '未配置总电表'} />
            </>
          )}
        />
      )}
      heatmap={(
        <MonthHeatmap
          monthNumber={monthNumber}
          leading={calendar.leading}
          days={calendar.days}
          {...(span.complete ? {} : { futureFrom: today.day + 1 })}
          caption={peakCaption(peak, `${days.length} / ${span.days} 天有计量`)}
          action={<PanelLink to="/energy-analysis/consumption" search={{ site: site.id }}>能耗分析</PanelLink>}
        />
      )}
      cost={(
        <CostPanel siteId={site.id} caption={tariff.data ? `${tariff.data.displayName} · 估算` : '站点未配置电价'} bills={<ConfirmedUtilityBills siteId={site.id} month={month} />}>
          {priced ? (
            <CostBreakdown periods={periods} charges={charges} energyKWh={cost.energyKWh} />
          ) : tariff.data === null ? (
            <CostMissing>为站点的电网进线发布电价后，报告按峰平谷单价与需量电价估算电费。</CostMissing>
          ) : (
            <CostMissing>{costMissing}：有 {formatDecimal(cost.unpricedKWh, 0)} kWh 无电价，电度电费未计。</CostMissing>
          )}
        </CostPanel>
      )}
      savings={<LiveSavings siteId={site.id} month={month} span={span} timeZone={timeZone} />}
      details={(
        <DetailRow>
          <CopTrendPanel rows={rows} />
          <MaintenancePanel
            siteId={site.id}
            alarms={alarms.data ? alarmSummary(alarms.data.alarms, span.from, span.to) : null}
            orders={workOrders.data ? workOrderSummary(workOrders.data, span.from, span.to) : null}
            {...(alarms.data && !alarms.data.complete ? { note: '告警超过读取上限，统计可能不全' } : {})}
          />
          <FindingsPanel siteId={site.id} findings={findings.data ? findingSummary(findings.data, span.from, span.to) : null} unavailable={findings.isError} />
        </DetailRow>
      )}
      footnote={<>{span.complete ? '' : '本月结束后的 1 日 03:00 存档。'}空调用电、供冷量取自空调总电表和冷量表的有效读数；电费按每段用电所在时段当时生效的分时电价估算{current.crossGapElectricityKWh > 0 ? `，含中断后补计电量 ${formatDecimal(current.crossGapElectricityKWh, 1)} kWh` : ''}；需量按 15 分钟平均功率计，正式电费以供电局结算为准。</>}
    />
  );
}
