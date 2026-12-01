import { useQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate, useSearch } from '@tanstack/react-router';
import { Archive, ChevronLeft, ChevronRight, Printer, RefreshCw } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { Panel, PanelHeader } from '@/blocks/panel';
import { PageMeta } from '@/blocks/page-header';
import { PageSkeleton, type BigNumber, type PageSkeletonProps } from '@/components/hvac/page-skeleton';
import { Button } from '@/components/ui/button';
import { PeriodTabs, type PeriodOption } from '@/components/ui/period-tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { METER_SCOPE_LABEL } from '@/features/billing/billing-model';
import { siteUtilityBillsQuery } from '@/features/billing/query';
import { DataGapBanner } from '@/features/data-gaps/DataGapBanner';
import { siteFindingsQuery } from '@/features/diagnostics/query';
import { copUnavailableText, relativeChange, sanitizeReportedCop, summaryCostBuckets } from '@/features/energy-analysis/consumption/model';
import { energyQueryNow, wallTime } from '@/lib/site-time';
import { measuresQuery, summaryQuery } from '@/features/savings/query';
import { monthToDate, STATUS_LABEL } from '@/features/savings/savings-model';
import { demandCharges, sumCosts, type DemandCharge } from '@/features/tariff/tariff-model';
import { formatDecimal } from '@/lib/operator-format';
import { monthlySnapshotQuery, useMonthDemand, useMonthEnergy, useMonthOperations, useSiteTariff } from '../query';
import {
  alarmSummary, findingSummary, recentMonths, reportWindow, snapshotDays, snapshotPeak, workOrderSummary,
  type ReportWindow, type StoredReport,
} from '../report-model';
import {
  Compare,
  CostMissing,
  CostPanel,
  CostTable,
  EfficiencyAndAnchorsPanel,
  energyFigure,
  energyText,
  monthLabel,
  NOT_ARCHIVED,
  OperationsPanel,
  PanelPlaceholder,
  ReportFootnote,
  type ReportHeader,
  SavingsPanel,
  TrendPanel,
} from './ReportParts';
import { YearlyReport } from './YearlyReport';

const siteRoute = getRouteApi('/_app/_site');

type ReportView = 'month' | 'year';
const VIEWS: readonly PeriodOption<ReportView>[] = [{ value: 'month', label: '月报' }, { value: 'year', label: '年报' }];


const CROSS_GAP_INFO = '累计读数间隔超过 1 小时的恢复电量：计入本月空调用电总量与电度电费，不摊入每日曲线';

/**
 * The report answers one question (DESIGN.md §5.3, 分析): how did the plant do this month (or year) against the
 * one before? Four numbers carry the answer, the daily energy chart shows where it went, savings sit beside it;
 * cost, then operations, break it down below. The same page prints as the PDF.
 */
export function ReportWorkspace() {
  const { site } = siteRoute.useRouteContext();
  const search = useSearch({ from: '/_app/_site/reports' });
  const navigate = useNavigate({ from: '/reports' });
  const now = useMemo(() => energyQueryNow(site.timezone), [site.timezone]);
  const view: ReportView = search.view ?? 'month';
  const months = useMemo(() => recentMonths(now, site.timezone), [now, site.timezone]);
  const month = search.month && months.includes(search.month) ? search.month : months[0];
  const currentYear = wallTime(now, site.timezone).year;
  const years = [currentYear, currentYear - 1, currentYear - 2];
  const year = search.year && years.includes(search.year) ? search.year : currentYear;
  const span = useMemo(() => reportWindow(month, now, site.timezone), [month, now, site.timezone]);
  const monthIndex = months.indexOf(month);

  const handlePrint = () => {
    const previousTitle = document.title;
    document.title = view === 'year'
      ? `${site.displayName} - ${year} 年能源报告`
      : `${site.displayName} - ${monthLabel(month)}能源报告`;
    try {
      globalThis.print();
    } finally {
      document.title = previousTitle;
    }
  };

  const actions = (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <PeriodTabs aria-label="报告周期" options={VIEWS} value={view} onValueChange={(value) => void navigate({ search: (previous) => ({ ...previous, view: value }), replace: true })} />
      {view === 'month' ? (
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="上一个月"
            disabled={monthIndex === months.length - 1}
            onClick={() => void navigate({ search: (previous) => ({ ...previous, month: months[monthIndex + 1] }), replace: true })}
          >
            <ChevronLeft />
          </Button>
          <Select value={month} onValueChange={(value) => void navigate({ search: (previous) => ({ ...previous, month: value }), replace: true })}>
            <SelectTrigger className="h-8 w-36" aria-label="报告月份"><SelectValue /></SelectTrigger>
            <SelectContent>{months.map((option) => <SelectItem key={option} value={option}>{monthLabel(option)}</SelectItem>)}</SelectContent>
          </Select>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="下一个月"
            disabled={monthIndex === 0}
            onClick={() => void navigate({ search: (previous) => ({ ...previous, month: months[monthIndex - 1] }), replace: true })}
          >
            <ChevronRight />
          </Button>
        </div>
      ) : (
        <Select value={String(year)} onValueChange={(value) => void navigate({ search: (previous) => ({ ...previous, year: Number(value) }), replace: true })}>
          <SelectTrigger className="h-8 w-28" aria-label="报告年份"><SelectValue /></SelectTrigger>
          <SelectContent>{years.map((option) => <SelectItem key={option} value={String(option)}>{option} 年</SelectItem>)}</SelectContent>
        </Select>
      )}
      <Button variant="outline" size="sm" onClick={handlePrint}>
        <Printer data-icon="inline-start" />
        导出 PDF
      </Button>
    </div>
  );

  if (view === 'year') {
    return (
      <YearlyReport
        key={year}
        year={year}
        now={now}
        header={{ title: '报告', description: `${site.displayName} · ${year} 年冷站能源报告`, actions }}
      />
    );
  }
  return (
    <MonthlyReport
      key={month}
      month={month}
      span={span}
      header={{ title: '报告', description: `${site.displayName} · ${monthLabel(month)}冷站能源报告 · ${periodRange(span, site.timezone).text}`, actions }}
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
        <div key={bill.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 tabular-nums">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="font-medium text-foreground">
              {METER_SCOPE_LABEL[bill.meterScope]} · 抄表 {bill.readingStartDate} 至 {bill.readingEndDate}
              {bill.invoiceNo ? ` · 单据号 ${bill.invoiceNo}` : ''}
            </span>
            <span className="text-muted-foreground">
              抄表电量 {formatDecimal(bill.billedEnergyKwh, 2)} kWh · 电度 ¥{formatDecimal(bill.energyChargeCny, 2)} · 基本 ¥{formatDecimal(bill.basicChargeCny, 2)} · 力调 {bill.powerFactorAdjustmentCny < 0 ? `-¥${formatDecimal(Math.abs(bill.powerFactorAdjustmentCny), 2)}` : `¥${formatDecimal(bill.powerFactorAdjustmentCny, 2)}`}
            </span>
          </div>
          <span className="flex items-baseline gap-3">
            <span className="text-sm font-semibold text-foreground">应收总电费 ¥{formatDecimal(bill.totalPayableCny, 2)}</span>
            <Link
              to="/energy-analysis/billing"
              search={{ site: siteId, view: 'bills', month, inspect: bill.id }}
              className="font-medium text-primary hover:underline print:hidden"
            >
              核对详情
            </Link>
          </span>
        </div>
      ))}
    </div>
  );
}

const MONTH_METRICS = ['空调用电', '供冷量', '综合能效', '电费', '日均用电', '最大需量'] as const;

/** The month's layout while its figures load: the same strip and panels, so nothing moves when they arrive. */
function MonthLoading({ header }: { readonly header: ReportHeader }) {
  return (
    <PageSkeleton
      header={{ ...header, meta: <PageMeta>读取中</PageMeta> }}
      metrics={MONTH_METRICS.map((label, index) => ({ key: label, label, value: null, missingReason: '读取中', ...(index > 3 ? { size: 'md' as const } : {}) }))}
      main={<PanelPlaceholder title="每日用电与能效" />}
    />
  );
}

/** A closed month reads from its snapshot when it has one; otherwise it is built from the records. */
function MonthlyReport({ month, span, header }: { readonly month: string; readonly span: ReportWindow; readonly header: ReportHeader }) {
  const { site } = siteRoute.useRouteContext();
  const snapshot = useQuery({ ...monthlySnapshotQuery(site.id, month), enabled: span.complete });
  if (span.complete && snapshot.isPending) return <MonthLoading header={header} />;
  if (snapshot.data) return <ArchivedMonthlyReport stored={snapshot.data} span={span} header={header} />;
  return <LiveMonthlyReport month={month} span={span} header={header} archiveUnavailable={snapshot.isError} />;
}

function periodRange(span: ReportWindow, timeZone: string) {
  const range = new Intl.DateTimeFormat('zh-CN', { timeZone, month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const offset = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' }).formatToParts(span.from).find((part) => part.type === 'timeZoneName')?.value.replace('GMT', 'UTC') ?? timeZone;
  return { range, text: `统计期间 ${range.format(span.from)} 至 ${range.format(span.to)} · 站点时间 ${offset === 'UTC' ? 'UTC+0' : offset}` };
}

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

const peakCaption = (peak: { label: string; electricityKWh: number } | null) => (peak ? `最多 ${peak.label} · ${formatDecimal(peak.electricityKWh, 0)} kWh` : undefined);

function ArchivedMonthlyReport({ stored, span, header }: { readonly stored: StoredReport; readonly span: ReportWindow; readonly header: ReportHeader }) {
  const { site } = siteRoute.useRouteContext();
  const report = stored.report;
  const previousMonth = useMemo(() => {
    const [year, number] = report.month.split('-').map(Number);
    const date = new Date(Date.UTC(year, number - 2, 1));
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  }, [report.month]);
  const previous = useQuery(monthlySnapshotQuery(site.id, previousMonth));
  const { meter, demand } = useMonthDemand(report.month, span);
  const { alarms, workOrders } = useMonthOperations(report.month, span);
  const charges = useCharges(span, demand.data);
  const peakDemand = usePeakDemand(demand.data);

  const { range } = periodRange(span, site.timezone);
  const generated = new Intl.DateTimeFormat('zh-CN', { timeZone: site.timezone, month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(stored.generatedAt));
  const before = previous.data?.report ?? null;
  const beforeMissing = previous.isError ? '上月存档暂不可用' : '上月未存档';
  const beforeText = (text: string) => (previous.isPending ? '…' : before === null ? beforeMissing : `上月 ${text}`);
  const copEval = sanitizeReportedCop(report.cop, report.coolingKWh, report.electricityKWh);
  const cop = copEval.cop;
  const previousCop = before ? sanitizeReportedCop(before.cop, before.coolingKWh, before.electricityKWh).cop : null;
  const trendRows = snapshotDays(report).map((row) => ({ ...row, cop: sanitizeReportedCop(row.cop).cop }));
  const costMissing = report.energyCostStatus === 'NO_TARIFF' ? '站点没有购电电价' : '月内有时段没有电价';
  const periods = report.tariffPeriods.map((period) => ({ code: period.code, energyKWh: period.electricityKWh, cost: period.costCNY, rate: period.electricityKWh > 0 ? period.costCNY / period.electricityKWh : 0 }));
  const demandCost = charges?.reduce((sum, charge) => sum + (charge.charge ?? 0), 0) ?? 0;

  const metrics: BigNumber[] = [
    {
      key: 'electricity',
      label: '空调用电',
      ...energyFigure(report.electricityKWh),
      compare: <Compare delta={before ? relativeChange(report.electricityKWh, before.electricityKWh) : null} invert>{beforeText(energyText(before?.electricityKWh ?? null))}</Compare>,
    },
    {
      key: 'cooling',
      label: '供冷量',
      ...energyFigure(report.coolingKWh),
      compare: <Compare delta={before ? relativeChange(report.coolingKWh, before.coolingKWh) : null} neutral>{beforeText(energyText(before?.coolingKWh ?? null))}</Compare>,
    },
    {
      key: 'cop',
      label: '综合能效 COP',
      value: cop === null ? null : formatDecimal(cop, 2),
      missingReason: copUnavailableText(copEval.unavailableReason),
      compare: <Compare delta={before ? relativeChange(cop, previousCop) : null}>{beforeText(previousCop === null ? '—' : formatDecimal(previousCop, 2))}</Compare>,
    },
    {
      key: 'cost',
      label: '电度电费',
      value: report.energyCostCNY === null ? null : `¥${formatDecimal(report.energyCostCNY, 0)}`,
      missingReason: `${costMissing}，未计`,
      compare: '分时电度，不含需量电费',
    },
    {
      key: 'daily',
      label: '日均用电',
      size: 'md',
      ...energyFigure(report.daysWithData ? report.electricityKWh / report.daysWithData : null),
      missingReason: '这个月没有计量',
      compare: `${report.daysWithData} / ${report.daysInMonth} 天有计量`,
    },
    {
      key: 'demand',
      label: '最大需量',
      size: 'md',
      value: peakDemand ? formatDecimal(peakDemand.demandKW, 1) : null,
      unit: 'kW',
      missingReason: meter ? '月内统计未满 15 分钟' : '没有总电表',
      compare: peakDemand ? range.format(new Date(peakDemand.at)) : undefined,
    },
  ];

  return (
    <PageSkeleton
      header={{ ...header, meta: <PageMeta icon={<Archive aria-hidden="true" />}>已存档 · 第 {stored.version} 版</PageMeta> }}
      metrics={metrics}
      main={(
        <TrendPanel
          title="每日用电与能效"
          caption={peakCaption(snapshotPeak(report))}
          rows={trendRows}
          unitLabel="空调用电 · kWh"
          emptyText="这个月没有日用电与能效数据"
          crossGapKWh={report.crossGapElectricityKWh}
          crossGapInfo={CROSS_GAP_INFO}
        />
      )}
      aside={<SavingsPanel siteId={site.id} totals={report.savings} note={`取自月结存档 · 本月 ${report.daysInMonth} 天`} />}
      breakdown={(
        <div className="flex flex-col gap-4">
          <CostPanel siteId={site.id} caption="分时电度电费取自存档，需量电费按当前记录现算" bills={<ConfirmedUtilityBills siteId={site.id} month={report.month} />}>
            {report.energyCostCNY !== null ? (
              <CostTable periods={periods} charges={charges} chargesNote={NOT_ARCHIVED} energyKWh={report.electricityKWh} />
            ) : (
              <CostMissing>{costMissing}，存档未计电费{demandCost ? `；需量电费现算 ${formatDecimal(demandCost, 0)} 元` : ''}。</CostMissing>
            )}
          </CostPanel>
          <EfficiencyAndAnchorsPanel layeredEfficiency={report.layeredEfficiency} meterBalance={report.meterBalance} conditionAnchors={report.conditionAnchors} />
        </div>
      )}
      detail={(
        <div className="flex flex-col gap-3">
          <OperationsPanel
            siteId={site.id}
            alarms={alarms.data ? alarmSummary(alarms.data.alarms, span.from, span.to) : null}
            orders={workOrders.data ? workOrderSummary(workOrders.data, span.from, span.to) : null}
            findings={report.findings}
            liveNote={NOT_ARCHIVED}
            truncated={alarms.data ? !alarms.data.complete : false}
          />
          <ReportFootnote>
            生成于 {generated} · 用能、能效、电度电费、节能与诊断取自月结存档，之后数据再变化也不会改变；需量、告警与工单{NOT_ARCHIVED}。正式电费以供电局结算为准。
          </ReportFootnote>
        </div>
      )}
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
      footer={pending || failed ? undefined : active.length === 0 ? '本月没有实施中的节能措施。' : (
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

function RetryPanel({ title, text, onRetry }: { readonly title: string; readonly text: string; readonly onRetry: () => void }) {
  return (
    <Panel role="region" aria-label={title}>
      <PanelHeader title={title} />
      <div className="flex h-80 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
        {text}
        <Button type="button" variant="outline" size="sm" onClick={onRetry}><RefreshCw data-icon="inline-start" aria-hidden="true" />重试</Button>
      </div>
    </Panel>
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
  const cost = useMemo(() => (energy.data ? sumCosts(summaryCostBuckets(energy.data.current)) : null), [energy.data]);

  const meta: ReactNode = !span.complete
    ? <PageMeta dot="live">本月进行中 · 统计到当前</PageMeta>
    : <PageMeta dot="warning">{archiveUnavailable ? '存档暂时读不到' : '还没有存档'} · 按当前记录现算</PageMeta>;
  const banner = span.complete ? null : <DataGapBanner siteId={site.id} timeZone={timeZone} />;

  if (energy.isPending) return <MonthLoading header={header} />;
  if (energy.isError || !energy.data) {
    return (
      <PageSkeleton
        header={{ ...header, meta }}
        main={<RetryPanel title="每日用电与能效" text="报告所需的能耗数据暂时读不到" onRetry={() => void energy.refetch()} />}
      />
    );
  }

  const { current, previous } = energy.data;
  const compareLabel = span.complete ? '上月' : '上月同期';
  const hasIncompleteTelemetry = current.missingMeters.length > 0 || current.incompleteBuckets > 0;
  const days = current.rows.filter((row) => row.electricityKWh !== null);
  const emptyMonth = days.length === 0 && current.electricityKWh === null && current.coolingKWh === null;
  const demandCost = charges?.reduce((sum, charge) => sum + (charge.charge ?? 0), 0) ?? 0;
  // As the archive does: a month with electricity no Tariff period covers has no energy cost.
  const priced = cost !== null && cost.unpricedKWh === 0;
  const costMissing = cost !== null && cost.energyKWh > 0 && cost.unpricedKWh >= cost.energyKWh ? '站点没有购电电价' : '月内有时段没有电价';
  const totalCost = priced ? cost.total + demandCost : null;
  // Every day of the month on the axis, so days without metering show as gaps.
  const byLabel = new Map(current.rows.map((row) => [row.label.split(' ')[0], row]));
  const monthNumber = Number(month.slice(5, 7));
  const rows = Array.from({ length: span.days }, (_, index) => {
    const label = `${monthNumber}/${index + 1}`;
    const row = byLabel.get(label);
    return {
      label,
      electricityKWh: row?.electricityKWh == null ? null : Math.round(row.electricityKWh),
      cop: row?.cop != null && Number.isFinite(row.cop) ? Number(row.cop.toFixed(2)) : null,
    };
  });
  // The busiest day is named only when the chart draws it.
  const peak = current.peak && rows.some((row) => row.label === current.peak!.label.split(' ')[0])
    ? { label: current.peak.label, electricityKWh: current.peak.electricityKWh! }
    : null;
  const { range } = periodRange(span, timeZone);
  const periods = priced
    ? cost.byPeriod.map((usage) => ({ code: usage.code, energyKWh: usage.energyKWh, cost: usage.cost, rate: usage.energyKWh > 0 ? usage.cost / usage.energyKWh : 0 }))
    : [];
  const incompleteText = current.missingMeters.length > 0
    ? `缺 ${current.missingMeters.join('、')} 读数，空调用电不含缺失设备，能效可能偏高`
    : `有 ${current.incompleteBuckets} 天读数不完整，能效可能偏高`;
  const status: PageSkeletonProps['status'] = emptyMonth
    ? { tone: 'info', text: '所选月份暂无计量数据，待冷站表计读数接入后自动汇总' }
    : hasIncompleteTelemetry
      ? { tone: 'minor', text: incompleteText }
      : current.excludedIntervals > 0
        ? { tone: 'info', text: `缺 ${current.excludedIntervals} 段数据：电表读数可疑或无效的时段不计入` }
        : undefined;

  const metrics: BigNumber[] = [
    {
      key: 'electricity',
      label: '空调用电',
      ...energyFigure(current.electricityKWh),
      missingReason: '没有计量数据',
      ...(current.missingMeters.length > 0 ? { severity: 'minor' as const } : {}),
      compare: <Compare delta={relativeChange(current.electricityKWh, previous.electricityKWh)} invert>{compareLabel} {energyText(previous.electricityKWh)}</Compare>,
    },
    {
      key: 'cooling',
      label: '供冷量',
      ...energyFigure(current.coolingKWh),
      missingReason: '没有计量数据',
      compare: <Compare delta={relativeChange(current.coolingKWh, previous.coolingKWh)} neutral>{compareLabel} {energyText(previous.coolingKWh)}</Compare>,
    },
    {
      key: 'cop',
      label: '综合能效 COP',
      value: current.cop === null ? null : formatDecimal(current.cop, 2),
      missingReason: copUnavailableText(current.copUnavailableReason, current.missingMeters),
      ...(hasIncompleteTelemetry && current.cop !== null ? { severity: 'minor' as const } : {}),
      compare: <Compare delta={relativeChange(current.cop, previous.cop)}>{compareLabel} {previous.cop === null ? '—' : formatDecimal(previous.cop, 2)}</Compare>,
    },
    {
      key: 'cost',
      label: '估算电费',
      value: totalCost === null ? null : `¥${formatDecimal(totalCost, 0)}`,
      missingReason: `${costMissing}，未计`,
      compare: '分时电度 + 需量，以结算为准',
    },
    {
      key: 'daily',
      label: '日均用电',
      size: 'md',
      ...energyFigure(days.length ? (current.electricityKWh ?? 0) / days.length : null),
      missingReason: `0 / ${span.days} 天有计量`,
      compare: `${days.length} / ${span.days} 天有计量`,
    },
    {
      key: 'demand',
      label: '最大需量',
      size: 'md',
      value: peakDemand ? formatDecimal(peakDemand.demandKW, 1) : null,
      unit: 'kW',
      missingReason: meter ? '月内统计未满 15 分钟' : '没有总电表',
      compare: peakDemand ? range.format(new Date(peakDemand.at)) : undefined,
    },
  ];

  return (
    <PageSkeleton
      header={{ ...header, meta }}
      {...(status ? { status } : {})}
      metrics={metrics}
      main={(
        <>
          {banner}
          <TrendPanel
            title="每日用电与能效"
            caption={peakCaption(peak)}
            rows={rows}
            unitLabel="空调用电 · kWh"
            emptyText="所选月份暂无日用电与能效计量数据"
            crossGapKWh={current.crossGapElectricityKWh}
            crossGapInfo={CROSS_GAP_INFO}
          />
        </>
      )}
      aside={<LiveSavings siteId={site.id} month={month} span={span} timeZone={timeZone} />}
      breakdown={(
        <CostPanel
          siteId={site.id}
          caption={tariff.data ? `${tariff.data.displayName} · 按分时电价估算` : '站点还没有配置电价'}
          bills={<ConfirmedUtilityBills siteId={site.id} month={month} />}
        >
          {priced ? (
            <CostTable periods={periods} charges={charges} energyKWh={cost.energyKWh} />
          ) : tariff.data === null ? (
            <CostMissing>为站点的电网进线发布电价后，报告按峰平谷单价与需量电价估算电费。</CostMissing>
          ) : (
            <CostMissing>{costMissing}：有 {formatDecimal(cost?.unpricedKWh ?? 0, 0)} kWh 没有电价，电度电费未计。</CostMissing>
          )}
        </CostPanel>
      )}
      detail={(
        <div className="flex flex-col gap-3">
          <OperationsPanel
            siteId={site.id}
            alarms={alarms.data ? alarmSummary(alarms.data.alarms, span.from, span.to) : null}
            orders={workOrders.data ? workOrderSummary(workOrders.data, span.from, span.to) : null}
            findings={findings.data ? findingSummary(findings.data, span.from, span.to) : null}
            findingsUnavailable={findings.isError}
            truncated={alarms.data ? !alarms.data.complete : false}
          />
          <ReportFootnote>
            {span.complete ? '' : '本月结束后的 1 日 03:00 存档。'}空调用电、供冷量取自空调总电表和冷量表的有效读数；电费按每段用电所在时段当时生效的分时电价估算，需量按 15 分钟平均功率计，正式电费以供电局结算为准。
          </ReportFootnote>
        </div>
      )}
    />
  );
}
