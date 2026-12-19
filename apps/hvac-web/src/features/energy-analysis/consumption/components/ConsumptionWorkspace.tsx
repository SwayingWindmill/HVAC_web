import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useNavigate, useSearch } from "@tanstack/react-router";
import { Download, RefreshCw } from "lucide-react";
import { useMemo } from "react";
import { Panel, PanelLink } from "@/blocks/panel";
import { DataFreshness } from "@/components/hvac/data-freshness";
import { PageSkeleton } from "@/components/hvac/page-skeleton";
import { Button } from "@/components/ui/button";
import { PeriodTabs, type PeriodOption } from "@/components/ui/period-tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CategoryTrend, destinationCsv, EnergyDestination } from "@/features/breakdown/components/EnergyDestination";
import { useEnergyBreakdown } from "@/features/breakdown/query";
import { DataGapBanner } from "@/features/data-gaps/DataGapBanner";
import { LoadBreakdown, LoadDescription, loadMetricTab, loadStatus } from "@/features/load/components/LoadTab";
import { useLoadOutlook } from "@/features/load/use-load-outlook";
import { dataGapsKeys } from "@/features/data-gaps/query";
import { siteTariffQuery } from "@/api/site-tariff";
import { PERIOD_LABEL, PERIOD_ORDER, sumCosts, type SiteTariffWithCalendar } from "@/features/tariff/tariff-model";
import { wallTime } from "@/lib/site-time";
import { isOneOf } from "@/lib/typed";
import { ENERGY_PERIODS, missingMetersText, periodWindow, summaryCostBuckets, type BucketComparison, type EnergyPeriod, type EnergySummary } from "../model";
import { useEnergyComparison } from "../query";
import { ConsumptionDetailTable } from "./ConsumptionDetailTable";
import { CompositionPanel, RhythmPanel } from "./CompositionPanels";
import { CostPanel } from "./CostPanel";
import { EfficiencyLayersPanel } from "./EfficiencyPanels";
import { GRANULARITY_COPY, PeriodChart, type Comparison, type ConsumptionMetric, type Pricing } from "./PeriodChart";

const siteRoute = getRouteApi("/_app/_site");

const ENERGY_PERIOD_KEYS = ["today", "7d", "month", "year"] as const satisfies readonly EnergyPeriod[];
const PERIOD_OPTIONS: readonly PeriodOption<EnergyPeriod>[] = ENERGY_PERIOD_KEYS.map((value) => ({ value, label: ENERGY_PERIODS[value] }));

/** What the period is compared with: the same span of the period before. */
const PREVIOUS_LABEL: Record<EnergyPeriod, string> = { today: "昨日同时段", "7d": "前 7 天", month: "上月同期", year: "去年同期" };

type ConsumptionView = "detail" | "flow" | "trend";
const CONSUMPTION_VIEWS = ["detail", "flow", "trend"] as const satisfies readonly ConsumptionView[];

/** Meter series arrive bucket by bucket: a watermark older than two hours means the meters stopped reporting. */
const ENERGY_REFRESH_MS = 60 * 60 * 1000;

const csvCell = (cell: string | number) => {
  const raw = String(cell);
  return /[",\r\n]/.test(raw) ? `"${raw.replace(/"/g, '""')}"` : raw;
};

function rangeLabel(period: EnergyPeriod, timeZone: string): string {
  const now = new Date();
  const { from } = periodWindow(period, now, timeZone);
  const day = (instant: Date) => { const local = wallTime(instant, timeZone); return `${String(local.month).padStart(2, "0")}/${String(local.day).padStart(2, "0")}`; };
  return period === "today" ? `今日 ${day(now)}` : `${day(from)} – ${day(now)}`;
}

/** Tariff periods the table splits energy into, hottest first. */
const tariffCodes = (tariff: SiteTariffWithCalendar) => PERIOD_ORDER.filter((code) => tariff.periods.some((period) => period.periodCode === code));

/**
 * 能耗分析 answers one question (DESIGN.md §5.3, 分析): how much did the plant use in the chosen period against
 * the same span before, and why? The metric tabs drive the anchor chart; the column beside it reads the chart
 * (what it cost, how each layer of the plant did, whether the meters agree); below sit the period's split by
 * category and the last week's hourly rhythm, then the detail tabs with what the charts do not show.
 * The 用电负荷 tab reads today, tomorrow and this month whatever the period: while it is open the period
 * control steps aside and the blocks below it answer whether the month's highest load will be passed.
 */
export function ConsumptionWorkspace() {
  const { site, principal } = siteRoute.useRouteContext();
  const queryClient = useQueryClient();
  const search = useSearch({ from: "/_app/_site/energy-analysis/consumption" });
  const navigate = useNavigate({ from: "/energy-analysis/consumption" });
  const period: EnergyPeriod = search.period ?? "today";
  const metric: ConsumptionMetric = search.metric ?? "electricityKWh";
  const view: ConsumptionView = search.view ?? "detail";
  const showsLoad = metric === "load";
  const metricsPeriod: EnergyPeriod = showsLoad ? "today" : period;
  const previousLabel = PREVIOUS_LABEL[metricsPeriod];
  const query = useEnergyComparison(metricsPeriod);
  const tariff = useQuery(siteTariffQuery(site.id));
  const destination = useEnergyBreakdown(metricsPeriod);
  const { load, forecast, refresh: refreshLoad } = useLoadOutlook({ siteId: site.id, timeZone: site.timezone, csrfToken: principal.session.csrfToken });
  const loadTab = useMemo(() => loadMetricTab(load), [load]);
  const comparison = query.data;
  const capabilities = principal.authorization.capabilities;
  const canOpenIntegrations = capabilities.includes("site.list") && (capabilities.includes("device.read") || capabilities.includes("asset.read"));

  const pricing = useMemo<Pricing | null>(() => {
    if (!tariff.data || !comparison) return null;
    const byLabel = (pick: (bucket: BucketComparison) => { electricityKWh: number | null; cost: BucketComparison["cost"] }) =>
      new Map(comparison.buckets.filter((bucket) => pick(bucket).electricityKWh !== null).map((bucket) => [bucket.label, sumCosts([pick(bucket)])]));
    return {
      current: sumCosts(summaryCostBuckets(comparison.current)),
      previous: sumCosts(summaryCostBuckets(comparison.previous)),
      byLabel: byLabel((bucket) => ({ electricityKWh: bucket.electricityKWh, cost: bucket.cost })),
      previousByLabel: byLabel((bucket) => ({ electricityKWh: bucket.previousElectricityKWh, cost: bucket.previousCost })),
      codes: tariffCodes(tariff.data),
    };
  }, [tariff.data, comparison]);

  const setSearch = (patch: { period?: EnergyPeriod; metric?: ConsumptionMetric; view?: ConsumptionView }) =>
    void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });

  const refresh = () => {
    void query.refetch();
    void destination.query.refetch();
    void destination.previous.refetch();
    void queryClient.invalidateQueries({ queryKey: dataGapsKeys.site(site.id) });
    refreshLoad();
  };

  const exportCsv = () => {
    if (!comparison) return;
    const codes = pricing?.codes ?? [];
    const lines = [
      [site.displayName, ENERGY_PERIODS[period], "站点当地时间"],
      [GRANULARITY_COPY[comparison.current.granularity].bucketHeader, "空调用电 kWh", `${previousLabel}用电 kWh`, ...codes.map((code) => `${PERIOD_LABEL[code]} kWh`), "供冷量 kWh", "综合能效 COP", ...(pricing ? ["估算电费 元"] : [])],
      ...comparison.buckets.map((row) => {
        const cost = pricing?.byLabel.get(row.label);
        return [
          row.label, row.electricityKWh ?? "", row.previousElectricityKWh ?? "",
          ...codes.map((code) => cost?.byPeriod.find((usage) => usage.code === code)?.energyKWh.toFixed(1) ?? ""),
          row.coolingKWh ?? "", row.cop?.toFixed(2) ?? "", ...(pricing ? [cost?.total.toFixed(0) ?? ""] : []),
        ];
      }),
      ...destinationCsv(destination, previousLabel),
    ];
    const url = URL.createObjectURL(new Blob(["﻿" + lines.map((line) => line.map(csvCell).join(",")).join("\n")], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${site.displayName}-能耗-${ENERGY_PERIODS[period]}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const status = comparison ? incompleteStatus(comparison.current) : null;
  const pageStatus = showsLoad ? loadStatus(load, site.id) : status ? {
    tone: "warning" as const,
    text: <span data-testid="consumption-incomplete-notice">{status}</span>,
    ...(canOpenIntegrations ? { action: <PanelLink to="/settings/integrations" search={{ site: site.id, view: "anomalies" }}>异常清洗留痕</PanelLink> } : {}),
  } : undefined;
  const breakdownPending = destination.registry.isPending || (destination.machines !== null && destination.machines.length > 0 && destination.query.isPending);

  return (
    <PageSkeleton
      header={{
        title: "能耗分析",
        description: showsLoad ? <LoadDescription forecast={forecast} timeZone={site.timezone} /> : (
          <span className="flex flex-wrap items-center gap-x-1.5">
            {comparison ? (
              <>
                <span data-testid="energy-freshness" className="inline-flex">
                  <DataFreshness observedAt={comparison.current.dataWatermark} refreshIntervalMs={ENERGY_REFRESH_MS} timeZone={site.timezone} />
                </span>
                <span aria-hidden="true">·</span>
              </>
            ) : null}
            <span className="whitespace-nowrap">{rangeLabel(period, site.timezone)}</span>
            <span aria-hidden="true">·</span>
            <span className="whitespace-nowrap">对比{previousLabel}</span>
          </span>
        ),
        actions: (
          <>
            {showsLoad ? null : <PeriodTabs aria-label="统计期间" options={PERIOD_OPTIONS} value={period} onValueChange={(value) => setSearch({ period: value })} />}
            <Button variant="outline" size="icon" aria-label="刷新能耗" title="刷新" onClick={refresh}>
              <RefreshCw aria-hidden="true" />
            </Button>
            {showsLoad ? null : (
              <Button variant="outline" disabled={!comparison?.buckets.length} onClick={exportCsv}>
                <Download aria-hidden="true" data-icon="inline-start" />
                导出
              </Button>
            )}
          </>
        ),
      }}
      {...(pageStatus ? { status: pageStatus } : {})}
      main={(
        <>
          <DataGapBanner siteId={site.id} timeZone={site.timezone} context="consumption" />
          {query.isPending ? (
            <Panel aria-label="期间用能" className="flex flex-col gap-4 p-4">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Skeleton className="h-14 rounded-lg" />
                <Skeleton className="h-14 rounded-lg" />
                <Skeleton className="h-14 rounded-lg" />
                <Skeleton className="h-14 rounded-lg" />
              </div>
              <Skeleton className="h-[340px] rounded-lg" />
            </Panel>
          ) : query.isError || !comparison ? (
            <Panel aria-label="期间用能">
              <div className="flex flex-col items-start gap-2 px-5 py-8">
                <p className="text-sm font-semibold">暂时无法获取能耗数据</p>
                <p className="text-xs text-muted-foreground">稍后点击重试，或更换统计期间。</p>
                <Button variant="outline" size="sm" onClick={() => void query.refetch()}>重试</Button>
              </div>
            </Panel>
          ) : (
            <PeriodChart
              comparison={comparison}
              previousLabel={previousLabel}
              metric={metric}
              onMetricChange={(next) => setSearch(showsLoad && next !== "load" ? { metric: next, period: "today" } : { metric: next })}
              timeZone={site.timezone}
              load={loadTab}
              showTodayPrefix={showsLoad}
            />
          )}
        </>
      )}
      asideFrom="5xl"
      aside={showsLoad ? undefined : (
        <>
          <CostPanel tariff={tariff} pricing={pricing} previousLabel={previousLabel} timeZone={site.timezone} onRetry={() => void tariff.refetch()} />
          <EfficiencyLayersPanel
            summary={comparison?.current ?? null}
            breakdown={destination.query.data}
            previousSummary={comparison?.previous ?? null}
            previousBreakdown={destination.previous.data}
            previousLabel={previousLabel}
            isPending={breakdownPending || query.isPending}
          />
        </>
      )}
      breakdown={showsLoad ? <LoadBreakdown load={load} siteId={site.id} csrfToken={principal.session.csrfToken} /> : (
        <div className="grid grid-cols-1 gap-4 @5xl/main:grid-cols-5">
          <div className="min-w-0 *:h-full @5xl/main:col-span-2"><CompositionPanel result={destination} previousLabel={previousLabel} /></div>
          <div className="min-w-0 *:h-full @5xl/main:col-span-3"><RhythmPanel /></div>
        </div>
      )}
      detail={comparison && !showsLoad ? (
        <DetailTabs
          comparison={comparison}
          view={view}
          onViewChange={(next) => setSearch({ view: next })}
          destination={destination}
          pricing={pricing}
          previousLabel={previousLabel}
          timeZone={site.timezone}
        />
      ) : null}
    />
  );
}

/** The status row's one line when the meters left part of the period out; null when everything was read. */
function incompleteStatus(summary: EnergySummary): string | null {
  if (summary.missingMeters.length === 0 && summary.incompleteBuckets === 0) return null;
  const scope = GRANULARITY_COPY[summary.granularity].incompleteScope;
  return summary.missingMeters.length > 0
    ? `计量不完整：${scope}缺少 ${missingMetersText(summary.missingMeters)} 读数`
    : `计量不完整：${scope}有 ${summary.incompleteBuckets} 个时段读数不完整`;
}

function DetailTabs({ comparison, view, onViewChange, destination, pricing, previousLabel, timeZone }: {
  readonly comparison: Comparison;
  readonly view: ConsumptionView;
  readonly onViewChange: (view: ConsumptionView) => void;
  readonly destination: ReturnType<typeof useEnergyBreakdown>;
  readonly pricing: Pricing | null;
  readonly previousLabel: string;
  readonly timeZone: string;
}) {
  const granularity = comparison.current.granularity;
  const copy = GRANULARITY_COPY[granularity];
  return (
    <Panel aria-label="能耗明细">
      <Tabs value={view} onValueChange={(value) => { if (isOneOf(CONSUMPTION_VIEWS, value)) onViewChange(value); }} className="gap-0">
        <header className="flex h-12 shrink-0 items-center gap-4 border-b border-divider px-4">
          <TabsList variant="line" className="h-12 gap-5 p-0">
            <TabsTrigger value="detail" className="h-12 flex-none px-0 after:bottom-0!">{copy.detailTitle}</TabsTrigger>
            <TabsTrigger value="flow" className="h-12 flex-none px-0 after:bottom-0!">用电去向</TabsTrigger>
            <TabsTrigger value="trend" className="h-12 flex-none px-0 after:bottom-0!">分项趋势</TabsTrigger>
          </TabsList>
          <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">
            {view === "detail" ? "kWh · 最新在前" : view === "flow" ? "按设备电表" : null}
          </span>
        </header>
        <TabsContent value="detail" className="overflow-x-auto">
          <ConsumptionDetailTable
            comparison={comparison}
            pricing={pricing}
            previousLabel={previousLabel}
            timeZone={timeZone}
            title={copy.detailTitle}
            bucketHeader={copy.bucketHeader}
            crossGapNote={copy.crossGapNote}
          />
        </TabsContent>
        <TabsContent value="flow">
          <EnergyDestination result={destination} previousLabel={previousLabel} bare />
        </TabsContent>
        <TabsContent value="trend">
          <CategoryTrend result={destination} granularity={granularity} timeZone={timeZone} />
        </TabsContent>
      </Tabs>
    </Panel>
  );
}
