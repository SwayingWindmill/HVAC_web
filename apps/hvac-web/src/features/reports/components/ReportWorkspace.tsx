import { useQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, Printer } from 'lucide-react';
import { useMemo } from 'react';
import { PageHeader, PageMeta } from '@/blocks/page-header';
import { InfoTip } from '@/components/info-tip';
import { Main } from '@/components/layout/Main';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PeriodTabs, type PeriodOption } from '@/components/ui/period-tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { METER_SCOPE_LABEL } from '@/features/billing/billing-model';
import { siteUtilityBillsQuery } from '@/features/billing/query';
import { DataGapBanner } from '@/features/data-gaps/DataGapBanner';
import { siteFindingsQuery } from '@/features/diagnostics/query';
import { copUnavailableText, relativeChange, sanitizeReportedCop, summaryCostBuckets } from '@/features/energy-analysis/consumption/model';
import { energyQueryNow, wallTime } from '@/lib/site-time';
import { measuresQuery, summaryQuery } from '@/features/savings/query';
import { monthToDate, STATUS_LABEL } from '@/features/savings/savings-model';
import { demandCharges, sumCosts } from '@/features/tariff/tariff-model';
import { formatDecimal } from '@/lib/operator-format';
import { monthlySnapshotQuery, useMonthDemand, useMonthEnergy, useMonthOperations, useSiteTariff } from '../query';
import {
  alarmSummary, findingSummary, recentMonths, reportWindow, snapshotDays, snapshotPeak, workOrderSummary,
  type ReportWindow, type StoredReport,
} from '../report-model';
import {
  CostTable,
  EfficiencyAndAnchorsSection,
  EnergyTrend,
  energyText,
  Figure,
  FigureGrid,
  monthLabel,
  NOT_ARCHIVED,
  OperationsGrid,
  ReportSheet,
  SavingsGrid,
  Section,
} from './ReportParts';
import { YearlyReport } from './YearlyReport';

const siteRoute = getRouteApi('/_app/_site');

type ReportView = 'month' | 'year';
const VIEWS: readonly PeriodOption<ReportView>[] = [{ value: 'month', label: '月报' }, { value: 'year', label: '年报' }];
const sheetFrame = 'mx-auto w-full max-w-[1040px]';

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

  return (
    <Main>
      <div className="print:hidden">
        <PageHeader
          title="报告"
          description={site.displayName}
          meta={view === 'year' ? <PageMeta>{year} 年</PageMeta> : span.complete ? <PageMeta dot="live">已结月</PageMeta> : <PageMeta dot="warning">本月进行中，统计到当前</PageMeta>}
          actions={(
            <div className="flex items-center gap-2 print:hidden">
              <PeriodTabs aria-label="报告周期" options={VIEWS} value={view} onValueChange={(value) => void navigate({ search: (previous) => ({ ...previous, view: value }), replace: true })} />
              {view === 'month' ? (
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="上一个月"
                    disabled={months.indexOf(month) === months.length - 1}
                    onClick={() => void navigate({ search: (previous) => ({ ...previous, month: months[months.indexOf(month) + 1] }), replace: true })}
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
                    disabled={months.indexOf(month) === 0}
                    onClick={() => void navigate({ search: (previous) => ({ ...previous, month: months[months.indexOf(month) - 1] }), replace: true })}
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
          )}
        />
      </div>
      {view === 'month' && !span.complete ? <DataGapBanner siteId={site.id} timeZone={site.timezone} className={sheetFrame} /> : null}
      {view === 'year' ? <YearlyReport key={year} year={year} now={now} /> : <MonthlyReport key={month} month={month} span={span} />}
    </Main>
  );
}

function ConfirmedUtilityBillsSidecar({ siteId, month }: { readonly siteId: string; readonly month: string }) {
  const confirmedBills = useQuery(siteUtilityBillsQuery(siteId, { billingMonth: month, status: 'CONFIRMED' }));
  if (!confirmedBills.data || confirmedBills.data.length === 0) return null;

  return (
    <div className="space-y-2 rounded-lg border border-border bg-muted/25 px-4 py-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-foreground">
          供电局结算电费单（○ 已确认归档 · {NOT_ARCHIVED}）
        </span>
      </div>
      <div className="space-y-2">
        {confirmedBills.data.map((bill) => (
          <div
            key={bill.id}
            className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-divider pt-2 first:border-t-0 first:pt-0 tabular-nums"
          >
            <div className="space-y-0.5">
              <div className="font-medium text-foreground">
                {METER_SCOPE_LABEL[bill.meterScope]} · 供电局抄表周期：{bill.readingStartDate} 至 {bill.readingEndDate}
                {bill.invoiceNo ? `（单据号 ${bill.invoiceNo}）` : ''}
              </div>
              <div className="text-muted-foreground">
                抄表电量 {formatDecimal(bill.billedEnergyKwh, 2)} kWh · 电度 ¥{formatDecimal(bill.energyChargeCny, 2)} · 基本 ¥{formatDecimal(bill.basicChargeCny, 2)} · 力调 {bill.powerFactorAdjustmentCny < 0 ? `-¥${formatDecimal(Math.abs(bill.powerFactorAdjustmentCny), 2)}` : `¥${formatDecimal(bill.powerFactorAdjustmentCny, 2)}`}
              </div>
            </div>
            <div className="flex items-baseline gap-3">
              <span className="text-sm font-semibold text-foreground">
                应收总电费 ¥{formatDecimal(bill.totalPayableCny, 2)}
              </span>
              <Link
                to="/energy-analysis/billing"
                search={{ site: siteId, view: 'bills', month, inspect: bill.id }}
                className="font-medium text-primary hover:underline print:hidden"
              >
                核对详情
              </Link>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ReportSheetSkeleton() {
  return (
    <div
      role="status"
      aria-label="正在加载报告"
      className={`${sheetFrame} overflow-hidden rounded-xl border bg-card px-10 py-9 shadow-xs`}
    >
      <div className="flex items-start justify-between gap-6 pb-7">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-3.5 w-32" />
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-4 w-72" />
        </div>
        <div className="flex flex-col items-end gap-2">
          <Skeleton className="h-5 w-16 rounded-md" />
          <Skeleton className="h-3.5 w-40" />
        </div>
      </div>
      <div className="grid grid-cols-4 gap-x-8 gap-y-6 border-t border-divider py-7">
        {Array.from({ length: 8 }, (_, index) => (
          <div key={index} className="flex flex-col gap-2">
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="h-7 w-28" />
            <Skeleton className="h-3.5 w-24" />
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-3 border-t border-divider pt-7">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-[200px] w-full rounded-lg" />
      </div>
    </div>
  );
}

/** A closed month reads from its snapshot when it has one; otherwise it is built from the records. */
function MonthlyReport({ month, span }: { readonly month: string; readonly span: ReportWindow }) {
  const { site } = siteRoute.useRouteContext();
  const snapshot = useQuery({ ...monthlySnapshotQuery(site.id, month), enabled: span.complete });
  if (span.complete && snapshot.isPending) return <ReportSheetSkeleton />;
  if (snapshot.data) return <ArchivedMonthlyReport stored={snapshot.data} span={span} />;
  return <LiveMonthlyReport month={month} span={span} archiveUnavailable={snapshot.isError} />;
}

const periodRange = (span: ReportWindow, timeZone: string) => {
  const range = new Intl.DateTimeFormat('zh-CN', { timeZone, month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const offset = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' }).formatToParts(span.from).find((part) => part.type === 'timeZoneName')?.value.replace('GMT', 'UTC') ?? timeZone;
  return { range, text: `统计期间 ${range.format(span.from)} 至 ${range.format(span.to)}${span.complete ? '' : '（本月进行中）'} · 站点时间 ${offset === 'UTC' ? 'UTC+0' : offset}` };
};

function ArchivedMonthlyReport({ stored, span }: { readonly stored: StoredReport; readonly span: ReportWindow }) {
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
  const tariff = useSiteTariff();
  const charges = useMemo(
    () => (tariff.data && demand.data ? demandCharges(demand.data, tariff.data, site.timezone, span.from) : null),
    [tariff.data, demand.data, site.timezone, span.from],
  );
  const peakDemand = useMemo(() => {
    let peak: { at: string; demandKW: number } | null = null;
    for (const hour of demand.data ?? []) if (hour.complete && (!peak || hour.demandKW > peak.demandKW)) peak = { at: hour.start, demandKW: hour.demandKW };
    return peak;
  }, [demand.data]);

  const { range, text } = periodRange(span, site.timezone);
  const generated = new Intl.DateTimeFormat('zh-CN', { timeZone: site.timezone, month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(stored.generatedAt));
  const before = previous.data?.report ?? null;
  const beforeMissing = previous.isError ? '上月存档暂不可用' : '上月未存档';
  const beforeNote = (value: number | null, digits = 0) => (previous.isPending ? '…' : before === null ? beforeMissing : `上月 ${digits ? (value === null ? '—' : formatDecimal(value, digits)) : energyText(value)}`);
  const reportCopEval = sanitizeReportedCop(report.cop, report.coolingKWh, report.electricityKWh);
  const reportCop = reportCopEval.cop;
  const prevReportCop = before ? sanitizeReportedCop(before.cop, before.coolingKWh, before.electricityKWh).cop : null;
  const trendRows = snapshotDays(report).map((row) => ({ ...row, cop: sanitizeReportedCop(row.cop).cop }));
  const costMissing = report.energyCostStatus === 'NO_TARIFF' ? '站点没有购电电价' : '月内有时段没有电价';
  const peak = snapshotPeak(report);
  const periods = report.tariffPeriods.map((period) => ({ code: period.code, energyKWh: period.electricityKWh, cost: period.costCNY, rate: period.electricityKWh > 0 ? period.costCNY / period.electricityKWh : 0 }));
  const demandCost = charges?.reduce((sum, charge) => sum + (charge.charge ?? 0), 0) ?? 0;

  return (
    <ReportSheet
      label={`${monthLabel(report.month)}能源报告`}
      kicker={`${site.displayName} · 冷站能源报告`}
      title={`${monthLabel(report.month)}能源报告`}
      period={text}
      archived
      status={`生成于 ${generated} · 第 ${stored.version} 版 · 覆盖 ${report.daysWithData} / ${report.daysInMonth} 天`}
      footnote={<>说明：本报告的用能、能效、电度电费、节能与诊断结论取自月结后存档的结果，之后数据再变化也不会改变；需量、告警与工单{NOT_ARCHIVED}。电费按每段用电所在时段当时生效的分时电价计算，正式电费以结算为准。{alarms.data && !alarms.data.complete ? ' 告警超过读取上限，统计可能不全。' : ''}</>}
    >
      <Section index={1} title="概要" description="与上月全月对比">
        <FigureGrid>
          <Figure label="空调用电" value={formatDecimal(report.electricityKWh, 0)} unit="kWh" delta={before ? relativeChange(report.electricityKWh, before.electricityKWh) : null} invert note={beforeNote(before?.electricityKWh ?? null)} />
          <Figure label="供冷量" value={formatDecimal(report.coolingKWh, 0)} unit="kWh" delta={before ? relativeChange(report.coolingKWh, before.coolingKWh) : null} note={beforeNote(before?.coolingKWh ?? null)} />
          <Figure
            label="综合能效"
            info="本月总供冷量 ÷ 本月总空调用电；冷机待机、低负荷或读数超出合理范围时不计算。"
            value={reportCop === null ? null : formatDecimal(reportCop, 2)}
            unit={reportCop === null ? undefined : 'COP'}
            delta={before ? relativeChange(reportCop, prevReportCop) : null}
            note={reportCop === null ? copUnavailableText(reportCopEval.unavailableReason) : beforeNote(prevReportCop, 2)}
          />
          <Figure
            label="电度电费"
            info="仅统计分时电量电费，不含基本（需量/容量）电费；正式电费以供电局结算单为准"
            value={report.energyCostCNY === null ? null : `¥${formatDecimal(report.energyCostCNY, 0)}`}
            note={report.energyCostCNY === null ? `${costMissing}，未计` : '按分时电价计算，不含需量电费'}
          />
          <Figure label="日均用电" value={report.daysWithData ? formatDecimal(report.electricityKWh / report.daysWithData, 0) : null} unit="kWh" note={`${report.daysWithData} / ${report.daysInMonth} 天有计量`} />
          <Figure label="用电最多的一天" value={peak ? formatDecimal(peak.electricityKWh, 0) : null} unit="kWh" note={peak?.label ?? '—'} />
          <Figure label="最大需量" value={peakDemand ? formatDecimal(peakDemand.demandKW, 1) : null} unit="kW" note={peakDemand ? `${range.format(new Date(peakDemand.at))} · ${NOT_ARCHIVED}` : meter ? NOT_ARCHIVED : '没有总电表'} />
          <Figure label="计量覆盖" value={String(report.daysWithData)} unit={`/ ${report.daysInMonth} 天`} note={before ? `上月 ${before.daysWithData} / ${before.daysInMonth} 天` : beforeMissing} />
        </FigureGrid>
      </Section>

      <Section index={2} title="用能与能效" description="最多的一天已标出">
        {(report.crossGapElectricityKWh ?? 0) > 0 ? (
          <p className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
            跨缺口电量 {formatDecimal(report.crossGapElectricityKWh!, 1)} kWh
            <InfoTip>累计读数间隔超过 1 小时的恢复电量：计入本月空调用电总量与电度电费，不摊入每日曲线</InfoTip>
          </p>
        ) : null}
        <EnergyTrend rows={trendRows} />
        <EfficiencyAndAnchorsSection
          layeredEfficiency={report.layeredEfficiency}
          meterBalance={report.meterBalance}
          conditionAnchors={report.conditionAnchors}
        />
      </Section>

      <Section index={3} title="电费构成" description="分时电度电费取自存档；需量电费按当前记录与电价现算，正式电费以结算为准">
        {report.energyCostCNY !== null ? (
          <CostTable periods={periods} charges={charges} chargesNote={NOT_ARCHIVED} energyKWh={report.electricityKWh} />
        ) : (
          <p className="text-sm text-muted-foreground">{costMissing}，存档未计电费{demandCost ? `；需量电费现算 ${formatDecimal(demandCost, 0)} 元` : ''}。</p>
        )}
        <ConfirmedUtilityBillsSidecar siteId={site.id} month={report.month} />
      </Section>

      <Section index={4} title="节能成效" description="对比没做措施时的预计用电（按实际供冷量与气候调整）">
        <SavingsGrid totals={report.savings} daysNote={`本月 ${report.daysInMonth} 天`} />
      </Section>

      <Section index={5} title="运行与维护" description="本月发生的告警、工单与诊断结论">
        <OperationsGrid
          alarms={alarms.data ? alarmSummary(alarms.data.alarms, span.from, span.to) : null}
          orders={workOrders.data ? workOrderSummary(workOrders.data, span.from, span.to) : null}
          findings={report.findings}
          liveNote={NOT_ARCHIVED}
        />
      </Section>
    </ReportSheet>
  );
}

/** The month's verified savings, and which measures were in verification during it. */
function LiveSavings({ siteId, month, span, timeZone }: { readonly siteId: string; readonly month: string; readonly span: ReportWindow; readonly timeZone: string }) {
  // Verified days are Site-local dates: the whole month once it is over, through today while it runs.
  const to = span.complete ? `${month}-${String(span.days).padStart(2, '0')}` : monthToDate(span.to, timeZone).to;
  const summary = useQuery(summaryQuery(siteId, `${month}-01`, to));
  const measures = useQuery(measuresQuery(siteId));
  if (summary.isPending || measures.isPending) return <Skeleton className="h-20" />;
  if (summary.isError || measures.isError) return <p className="text-sm text-muted-foreground">节能统计暂时读不到</p>;
  const active = measures.data.filter((measure) => measure.implementedAt !== null
    && Date.parse(measure.implementedAt) < span.to.getTime() && (measure.endedAt === null || Date.parse(measure.endedAt) > span.from.getTime()));
  return (
    <>
      <SavingsGrid totals={summary.data.totals} daysNote={span.complete ? `本月 ${span.days} 天` : '每天 02:00 统计前一天'} />
      <p className="text-sm text-muted-foreground">
        {active.length === 0
          ? '本月没有实施中的节能措施。'
          : active.map((measure) => `「${measure.name}」${measure.baseline?.trusted ? STATUS_LABEL[measure.status] : '对比基线不可靠，未统计'}`).join('；')}
      </p>
    </>
  );
}

function LiveMonthlyReport({ month, span, archiveUnavailable }: { readonly month: string; readonly span: ReportWindow; readonly archiveUnavailable: boolean }) {
  const { site } = siteRoute.useRouteContext();
  const timeZone = site.timezone;
  const energy = useMonthEnergy(month, span);
  const { meter, demand } = useMonthDemand(month, span);
  const { alarms, workOrders } = useMonthOperations(month, span);
  const findings = useQuery(siteFindingsQuery(site.id));
  const tariff = useSiteTariff();

  const cost = useMemo(() => (energy.data ? sumCosts(summaryCostBuckets(energy.data.current)) : null), [energy.data]);
  const charges = useMemo(
    () => (tariff.data && demand.data ? demandCharges(demand.data, tariff.data, timeZone, span.from) : null),
    [tariff.data, demand.data, timeZone, span.from],
  );
  const peakDemand = useMemo(() => {
    let peak: { at: string; demandKW: number } | null = null;
    for (const hour of demand.data ?? []) if (hour.complete && (!peak || hour.demandKW > peak.demandKW)) peak = { at: hour.start, demandKW: hour.demandKW };
    return peak;
  }, [demand.data]);

  if (energy.isPending) return <ReportSheetSkeleton />;
  if (energy.isError || !energy.data) {
    return (
      <div className={`${sheetFrame} flex flex-col items-center gap-3 rounded-xl border bg-card px-6 py-16 text-center text-sm text-muted-foreground`}>
        <span>报告所需的能耗数据暂时读不到</span>
        <Button type="button" variant="outline" size="sm" onClick={() => void energy.refetch()}>重试</Button>
      </div>
    );
  }

  const { current, previous } = energy.data;
  const monthCop = current.cop;
  const prevMonthCop = previous.cop;
  const hasIncompleteTelemetry = current.missingMeters.length > 0 || current.incompleteBuckets > 0;
  const previousHasEnergy = previous.electricityKWh !== null || previous.coolingKWh !== null;
  const copNote = monthCop === null
    ? copUnavailableText(current.copUnavailableReason, current.missingMeters)
    : hasIncompleteTelemetry
      ? (
        <span className="inline-flex items-center gap-1 text-warning-text">
          <span aria-hidden="true">▲</span>
          {current.missingMeters.length > 0 ? `缺 ${current.missingMeters.join('、')}，能效可能偏高` : '部分日期不完整，能效可能偏高'}
        </span>
      )
      : prevMonthCop === null
        ? (previousHasEnergy ? '上月 —' : '上月没有数据')
        : `上月 ${formatDecimal(prevMonthCop, 2)}`;
  const completenessValue = hasIncompleteTelemetry
    ? '不完整'
    : current.excludedIntervals > 0
      ? `缺 ${current.excludedIntervals} 段数据`
      : '完整';
  const completenessNote = hasIncompleteTelemetry
    ? (current.missingMeters.length > 0
      ? `缺 ${current.missingMeters.join('、')}${current.excludedIntervals > 0 ? ` · 另有 ${current.excludedIntervals} 段可疑或无效` : '，用电合计不含缺失设备'}`
      : `有 ${current.incompleteBuckets} 天读数不完整${current.excludedIntervals > 0 ? ` · 另有 ${current.excludedIntervals} 段可疑或无效` : ''}`)
    : current.excludedIntervals > 0
      ? '电表读数可疑或无效的时段不计入'
      : '全部时段有效';
  const demandCost = charges?.reduce((sum, charge) => sum + (charge.charge ?? 0), 0) ?? 0;
  // As the archive does: a month with electricity no Tariff period covers has no energy cost.
  const priced = cost !== null && cost.unpricedKWh === 0;
  const costMissing = cost !== null && cost.energyKWh > 0 && cost.unpricedKWh >= cost.energyKWh ? '站点没有购电电价' : '月内有时段没有电价';
  const totalCost = priced ? cost.total + demandCost : null;
  const days = current.rows.filter((row) => row.electricityKWh !== null);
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
  const { range, text } = periodRange(span, timeZone);
  const periods = priced
    ? cost.byPeriod.map((usage) => ({ code: usage.code, energyKWh: usage.energyKWh, cost: usage.cost, rate: usage.energyKWh > 0 ? usage.cost / usage.energyKWh : 0 }))
    : [];

  return (
    <ReportSheet
      label={`${monthLabel(month)}能源报告`}
      kicker={`${site.displayName} · 冷站能源报告`}
      title={`${monthLabel(month)}能源报告`}
      period={text}
      archived={false}
      status={span.complete ? (archiveUnavailable ? '报告存档暂时读不到，按当前记录现算' : '这个月还没有存档，按当前记录现算') : '本月结束后的 1 日 03:00 存档'}
      footnote={<>说明：空调用电、供冷量取自空调总电表和冷量表的有效读数；电度电费按每段用电所在时段当时生效的分时电价估算，需量按 15 分钟平均功率计，正式电费以结算为准。{alarms.data && !alarms.data.complete ? ' 告警超过读取上限，统计可能不全。' : ''}</>}
    >
      <Section index={1} title="概要" description={span.complete ? '与上月全月对比' : '与上月同期对比'}>
        {days.length === 0 && current.electricityKWh === null && current.coolingKWh === null ? (
          <div
            role="status"
            data-testid="report-empty-month-notice"
            className="rounded-lg border border-divider bg-muted/35 px-3.5 py-2.5 text-xs text-muted-foreground"
          >
            所选月份暂无计量数据，待冷站表计读数接入后自动汇总。
          </div>
        ) : null}
        <FigureGrid>
          <Figure label="空调用电" value={current.electricityKWh === null ? null : formatDecimal(current.electricityKWh, 0)} unit="kWh" delta={relativeChange(current.electricityKWh, previous.electricityKWh)} invert note={`上月 ${energyText(previous.electricityKWh)}`} />
          <Figure label="供冷量" value={current.coolingKWh === null ? null : formatDecimal(current.coolingKWh, 0)} unit="kWh" delta={relativeChange(current.coolingKWh, previous.coolingKWh)} note={`上月 ${energyText(previous.coolingKWh)}`} />
          <Figure
            label="综合能效"
            info="本月总供冷量 ÷ 本月总空调用电（按有配对读数的日期合计）；冷机待机、低负荷或读数超出合理范围时不计算。"
            value={monthCop === null ? null : formatDecimal(monthCop, 2)}
            unit={monthCop === null ? undefined : 'COP'}
            delta={relativeChange(monthCop, prevMonthCop)}
            note={copNote}
          />
          <Figure
            label="估算电费"
            info="按站点分时电价估算电度电费并计入当前需量估算，正式电费以供电局结算单为准"
            value={totalCost === null ? null : `¥${formatDecimal(totalCost, 0)}`}
            note={totalCost === null ? `${costMissing}，未计` : '按分时电价估算，以结算为准'}
          />
          <Figure label="日均用电" value={days.length ? formatDecimal((current.electricityKWh ?? 0) / days.length, 0) : null} unit="kWh" note={`${days.length} / ${span.days} 天有计量`} />
          <Figure label="用电最多的一天" value={current.peak ? formatDecimal(current.peak.electricityKWh!, 0) : null} unit="kWh" note={current.peak?.label ?? '—'} />
          <Figure label="最大需量" value={peakDemand ? formatDecimal(peakDemand.demandKW, 1) : null} unit="kW" note={peakDemand ? range.format(new Date(peakDemand.at)) : meter ? '本月统计未满 15 分钟' : '没有总电表'} />
          <Figure label="数据完整性" value={completenessValue} note={completenessNote} />
        </FigureGrid>
      </Section>

      <Section index={2} title="用能与能效" description="最多的一天已标出">
        {hasIncompleteTelemetry ? (
          <div
            role="status"
            aria-label="电表计量不完整提示"
            data-testid="report-incomplete-notice"
            className="flex flex-wrap items-center gap-2 rounded-lg border border-warning-soft bg-warning-soft/45 px-3.5 py-2 text-xs text-foreground"
          >
            <Badge variant="warning">▲ 不完整</Badge>
            <span className="font-medium text-warning-text">
              {current.missingMeters.length > 0
                ? `本月缺少 ${current.missingMeters.join('、')} 读数`
                : `本月有 ${current.incompleteBuckets} 天读数不完整`}
            </span>
            <span className="text-muted-foreground">
              空调用电未包含缺失设备，综合能效可能偏高，对比时请留意。
            </span>
          </div>
        ) : null}
        {current.crossGapElectricityKWh > 0 ? (
          <p className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
            跨缺口电量 {formatDecimal(current.crossGapElectricityKWh, 1)} kWh
            <InfoTip>累计读数间隔超过 1 小时的恢复电量：计入本月空调用电总量与电度电费，不摊入每日曲线</InfoTip>
          </p>
        ) : null}
        <EnergyTrend rows={rows} />
      </Section>

      <Section index={3} title="电费构成" description={tariff.data ? `${tariff.data.displayName} · 按分时电价估算，正式电费以结算为准` : '站点还没有配置电价'}>
        {priced ? (
          <CostTable periods={periods} charges={charges} energyKWh={cost.energyKWh} />
        ) : tariff.data === null ? (
          <p className="text-sm text-muted-foreground">为站点的电网进线发布电价后，报告按峰平谷单价与需量电价估算电费。</p>
        ) : (
          <p className="text-sm text-muted-foreground">{costMissing}：有 {formatDecimal(cost?.unpricedKWh ?? 0, 0)} kWh 没有电价，电度电费未计。</p>
        )}
        <ConfirmedUtilityBillsSidecar siteId={site.id} month={month} />
      </Section>

      <Section index={4} title="节能成效" description="对比没做措施时的预计用电（按实际供冷量与气候调整）">
        <LiveSavings siteId={site.id} month={month} span={span} timeZone={timeZone} />
      </Section>

      <Section index={5} title="运行与维护" description="本月发生的告警、工单与诊断结论">
        <OperationsGrid
          alarms={alarms.data ? alarmSummary(alarms.data.alarms, span.from, span.to) : null}
          orders={workOrders.data ? workOrderSummary(workOrders.data, span.from, span.to) : null}
          findings={findings.data ? findingSummary(findings.data, span.from, span.to) : null}
          findingsUnavailable={findings.isError}
        />
      </Section>
    </ReportSheet>
  );
}
