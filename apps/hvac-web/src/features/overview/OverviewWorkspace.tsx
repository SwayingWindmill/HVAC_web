import { memo, useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { MetricTabsChartCard, type MetricTab } from "@/components/metric-tabs-chart-card";
import { Panel, PanelHeader, PanelLink } from "@/blocks/panel";
import { PageSkeleton, type BigNumber } from "@/components/hvac/page-skeleton";
import { InfoTip } from "@/components/info-tip";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useSiteEquipment } from "@/features/assets/use-device-names";
import { DataGapBanner } from "@/features/data-gaps/DataGapBanner";
import { dataGapsKeys } from "@/features/data-gaps/query";
import { siteFindingsQuery } from "@/features/diagnostics/query";
import { activeAlarmsQuery } from "@/features/alarms/alarm-api";
import { sortAlarmsForOperators } from "@/features/alarms/alarm-presentation";
import { completeOnly, relativeChange, summaryCostBuckets } from "@/features/energy-analysis/consumption/model";
import { useTodayAgainstYesterday } from "@/features/energy-analysis/consumption/query";
import { DataFreshness } from "@/components/hvac/data-freshness";
import { LiveIndicator } from "@/features/operations/realtime/device-presentation";
import { equipmentStatus } from "@/features/operations/realtime/plant-model";
import { costsByLabel, sumCosts } from "@/features/tariff/tariff-model";
import { useRealtimePlant } from "@/features/operations/realtime/use-realtime-plant";
import { measuresQuery, summaryQuery } from "@/features/savings/query";
import { monthToDate } from "@/features/savings/savings-model";
import { sortWorkOrdersForOperators } from "@/features/work-orders/work-order-presentation";
import { openWorkOrdersQuery } from "@/features/work-orders/work-order-queries";
import { formatDecimal, getDateTimeFormatter, stripEndpointSuffix } from "@/lib/operator-format";
import { AttentionPanel, attentionLoadState, buildAttentionItems, type AttentionSources } from "./AttentionPanel";
import { monthSavings, overviewStatus } from "./overview-model";
import { PlantNowPanel } from "./PlantNowPanel";
import { SavingsPanel } from "./SavingsPanel";

const siteRoute = getRouteApi("/_app/_site");
const pageRoute = getRouteApi("/_app/_site/overview");
const known = (value: number | null, digits: number) => (value === null ? null : formatDecimal(value, digits));

type OverviewMetric = "electricityKWh" | "coolingKWh" | "cop" | "cost";

const HOURLY_METRIC_TITLE: Readonly<Record<OverviewMetric, string>> = {
  electricityKWh: "今日每小时用电",
  coolingKWh: "今日每小时供冷量",
  cop: "今日综合能效走势",
  cost: "今日每小时电费",
};

function todayLabel(timeZone: string): string {
  return getDateTimeFormatter("zh-CN", { timeZone, month: "long", day: "numeric", weekday: "short" }).format(new Date()).replace("日", " 日 ").replace("月", " 月 ").replace(/\s+/g, " ").trim();
}

/** The Site's UTC offset as operators write it, e.g. UTC+8. */
function offsetLabel(timeZone: string): string {
  const part = getDateTimeFormatter("en-US", { timeZone, timeZoneName: "shortOffset" }).formatToParts(new Date()).find((piece) => piece.type === "timeZoneName");
  return (part?.value ?? "GMT").replace("GMT", "UTC").replace(/^UTC$/, "UTC+0");
}

const TodayAgainstYesterday = memo(function TodayAgainstYesterday({ metric, onMetricChange }: { readonly metric: OverviewMetric; readonly onMetricChange: (metric: OverviewMetric) => void }) {
  const { site } = siteRoute.useRouteContext();
  const comparison = useTodayAgainstYesterday();
  const priced = useMemo(() => {
    if (!comparison.data) return null;
    const { today, wholeYesterday } = comparison.data;
    const todayCost = sumCosts(summaryCostBuckets(today));
    return todayCost.energyKWh > todayCost.unpricedKWh
      ? { today: costsByLabel(today.rows), yesterday: costsByLabel(wholeYesterday.rows) }
      : null;
  }, [comparison.data]);
  const chartData = useMemo(() => {
    if (!comparison.data) return [];
    return completeOnly(comparison.data.hours).map((hour) => ({
      ...hour,
      cost: hour.electricityKWh === null ? null : priced?.today.get(hour.label) ?? null,
      previousCost: priced?.yesterday.get(hour.label) ?? null,
    }));
  }, [comparison.data, priced]);

  if (comparison.isPending || comparison.isError) {
    return (
      <Panel role="region" aria-label="今日用能">
        <PanelHeader title="今日用能" action={<PanelLink to="/energy-analysis/consumption" search={{ site: site.id }}>能耗分析</PanelLink>} />
        {comparison.isPending ? <Skeleton className="m-4 h-[260px]" /> : (
          <div className="flex h-[260px] flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
            今日能耗暂时无法读取
            <Button variant="outline" size="sm" onClick={() => void comparison.refetch()}><RefreshCw data-icon="inline-start" aria-hidden="true" />重试</Button>
          </div>
        )}
      </Panel>
    );
  }
  const { today, completed } = comparison.data;
  // A day none of whose electricity was priced (no Tariff) has no cost tab; a partly priced one says so.
  const todayCost = sumCosts(summaryCostBuckets(today));
  const todayCompletedCost = sumCosts(completed.current.costBuckets);
  const yesterdayCompletedCost = sumCosts(completed.previous.costBuckets);
  const incompleteCaption = today.missingMeters.length > 0 ? `不完整，缺 ${today.missingMeters.join("、")}` : undefined;
  const metrics: MetricTab<OverviewMetric>[] = [
    {
      key: "electricityKWh",
      label: "今日空调用电",
      compareKey: "previousElectricityKWh",
      value: known(today.electricityKWh, 1),
      delta: relativeChange(completed.current.electricityKWh, completed.previous.electricityKWh),
      unit: "kWh",
      fractionDigits: 1,
      invertDelta: true,
      ...(incompleteCaption ? { caption: incompleteCaption } : {}),
    },
    {
      key: "coolingKWh",
      label: "今日供冷量",
      compareKey: "previousCoolingKWh",
      value: known(today.coolingKWh, 1),
      delta: relativeChange(completed.current.coolingKWh, completed.previous.coolingKWh),
      unit: "kWh",
      fractionDigits: 1,
      neutralDelta: true,
    },
    {
      key: "cop",
      label: "今日综合能效",
      compareKey: "previousCop",
      value: known(today.cop, 2),
      delta: relativeChange(completed.current.cop, completed.previous.cop),
      unit: "COP",
      fractionDigits: 2,
    },
    ...(priced ? [{
      key: "cost" as const,
      label: "今日电费（估算）",
      compareKey: "previousCost",
      value: todayCost.energyKWh > 0 ? formatDecimal(todayCost.total, 0) : null,
      delta: relativeChange(
        todayCompletedCost.energyKWh > 0 ? todayCompletedCost.total : null,
        yesterdayCompletedCost.energyKWh > 0 ? yesterdayCompletedCost.total : null,
      ),
      unit: "元",
      fractionDigits: 0,
      invertDelta: true,
      ...(todayCost.unpricedKWh > 0.5 ? { caption: <span className="block text-balance">另有 {formatDecimal(todayCost.unpricedKWh, 0)} kWh 没有电价，未计入</span> } : {}),
    }] : []),
  ];
  return (
    <MetricTabsChartCard
      role="region"
      aria-label="今日用能"
      title="今日用能"
      caption={`累计 · 00:00 至 ${getDateTimeFormatter("zh-CN", { timeZone: site.timezone, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date())}`}
      action={<PanelLink to="/energy-analysis/consumption" search={{ site: site.id }}>能耗分析</PanelLink>}
      chartTitle={<><span className="font-semibold">{HOURLY_METRIC_TITLE[metric]}</span><span className="text-xs text-muted-foreground">按站点当地时间，与昨日同时段对比</span></>}
      data={chartData}
      xKey="label"
      selected={metric}
      onSelectedChange={onMetricChange}
      color="var(--chart-1)"
      compareColor="var(--chart-5)"
      compareLabel="昨日"
      showYAxis
      showLegend
      dots
      yDomain="zero"
      chartClassName="h-[200px]"
      empty="今日还没有计量数据"
      metrics={metrics}
    />
  );
});

function OverviewLiveActions({ latestSampleAt, timeZone, onRefresh }: {
  readonly latestSampleAt: string | null;
  readonly timeZone: string;
  readonly onRefresh: () => void;
}) {
  return (
    <>
      <DataFreshness observedAt={latestSampleAt} refreshIntervalMs={30_000} timeZone={timeZone} />
      <Button variant="outline" onClick={onRefresh}>
        <RefreshCw aria-hidden="true" data-icon="inline-start" />
        刷新
      </Button>
    </>
  );
}

/**
 * The overview answers one question (DESIGN.md §5.3, 态势总览): is this Site all right now, and what waits on
 * the operator? The status row and the list of things to handle carry the answer; four numbers say what the
 * Site saved this month and whether its equipment runs; the plant now and the savings measures sit beside the
 * list, today's energy chart under it.
 */
export function OverviewWorkspace() {
  const { site, principal } = siteRoute.useRouteContext();
  const search = pageRoute.useSearch();
  const navigate = useNavigate({ from: "/overview" });
  const queryClient = useQueryClient();
  const equipment = useSiteEquipment(site.id);
  const { plant, registry, mode, refresh } = useRealtimePlant();
  const comparison = useTodayAgainstYesterday();
  const capabilities = principal.authorization.capabilities;
  const canListAlarms = capabilities.includes("alarm.list");
  const canListWorkOrders = capabilities.includes("work-order.list");
  const alarms = useQuery({ ...activeAlarmsQuery(site.id), enabled: canListAlarms });
  const workOrders = useQuery({ ...openWorkOrdersQuery(site.id), enabled: canListWorkOrders });
  const findings = useQuery(siteFindingsQuery(site.id));
  const month = useMemo(() => monthToDate(new Date(), site.timezone), [site.timezone]);
  const savingsSummary = useQuery(summaryQuery(site.id, month.from, month.to));
  const measures = useQuery(measuresQuery(site.id));

  const activeAlarms = useMemo(() => sortAlarmsForOperators(alarms.data?.items ?? []), [alarms.data]);
  const openOrders = useMemo(() => sortWorkOrdersForOperators(workOrders.data ?? []), [workOrders.data]);
  const recentFindings = useMemo(() => {
    const weekAgo = Date.now() - 7 * 86_400_000;
    return (findings.data ?? []).filter((finding) => Date.parse(finding.evaluationTo) >= weekAgo);
  }, [findings.data]);
  const deviceName = useCallback((deviceId: string) => {
    const name = equipment.nameByDevice.get(deviceId);
    return name ? stripEndpointSuffix(name) : "—";
  }, [equipment.nameByDevice]);
  const assetName = useCallback((assetId: string) => {
    const name = equipment.nameByAsset.get(assetId);
    return name ? stripEndpointSuffix(name) : "—";
  }, [equipment.nameByAsset]);

  const sources: AttentionSources = useMemo(() => ({
    alarms: { data: canListAlarms ? activeAlarms : undefined, isPending: canListAlarms && alarms.isPending, isError: canListAlarms && alarms.isError, allowed: canListAlarms, onRetry: () => void alarms.refetch() },
    findings: { data: recentFindings, isPending: findings.isPending, isError: findings.isError, onRetry: () => void findings.refetch() },
    workOrders: { data: canListWorkOrders ? openOrders : undefined, isPending: canListWorkOrders && workOrders.isPending, isError: canListWorkOrders && workOrders.isError, allowed: canListWorkOrders, onRetry: () => void workOrders.refetch() },
  }), [activeAlarms, alarms, canListAlarms, canListWorkOrders, findings, openOrders, recentFindings, workOrders]);
  const items = useMemo(
    () => buildAttentionItems(sources, { principalId: principal.principalId, deviceName, assetName }),
    [assetName, deviceName, principal.principalId, sources],
  );
  const status = overviewStatus(items, attentionLoadState(sources));

  const handleMetricChange = useCallback(
    (metric: OverviewMetric) => void navigate({ search: (previous) => ({ ...previous, metric }), replace: true }),
    [navigate],
  );
  const handleRefresh = useCallback(() => {
    refresh();
    void queryClient.invalidateQueries({ queryKey: ["energy-series", site.id] });
    void queryClient.invalidateQueries({ queryKey: dataGapsKeys.site(site.id) });
    if (canListAlarms) void alarms.refetch();
    if (canListWorkOrders) void workOrders.refetch();
    void findings.refetch();
  }, [alarms, canListAlarms, canListWorkOrders, findings, queryClient, refresh, site.id, workOrders]);

  // The strip leads with what the Site saved this month, the value the owner pays the platform for; the plant's
  // own readings (COP, power, cooling) sit in 冷站此刻 beside the list.
  const plantStatus = equipmentStatus(plant);
  const saved = monthSavings({
    pending: savingsSummary.isPending || measures.isPending,
    failed: savingsSummary.isError || measures.isError,
    totals: savingsSummary.data?.totals,
    reporting: measures.data?.filter((measure) => measure.status === "IMPLEMENTED") ?? [],
  });
  const verified = saved.state === "verified" ? saved : null;
  const savingsGap = saved.state === "verified" ? undefined : saved.state === "pending" ? saved.reason : "暂无";
  const metrics: BigNumber[] = [
    {
      key: "saved-cost",
      label: "本月节省电费",
      value: verified ? formatDecimal(verified.avoidedCost, 0) : null,
      unit: "元",
      missingReason: saved.state === "verified" ? undefined : saved.reason,
      compare: verified ? (
        <span className="inline-flex items-center gap-1">
          {verified.unpricedHours > 0 ? `已核实 ${verified.days} 天，${verified.unpricedHours} 小时没有电价未计入` : `已核实 ${verified.days} 天`}
          <InfoTip>只统计已登记、已核实的节能措施：节电量 = 不采取措施时预计的用电（按实际供冷量调整）− 实际用电</InfoTip>
        </span>
      ) : undefined,
    },
    {
      key: "saved-energy",
      label: "本月节电",
      value: verified ? formatDecimal(verified.avoidedKWh, 0) : null,
      unit: "kWh",
      missingReason: savingsGap,
      compare: verified ? "比不采取措施少用的电" : undefined,
    },
    {
      key: "saving-rate",
      label: "节电率",
      value: verified?.rate != null ? formatDecimal(verified.rate * 100, 1) : null,
      unit: "%",
      missingReason: verified ? "冷站本月没有用电记录" : savingsGap,
      compare: verified ? "占不采取措施时用电的比例" : undefined,
    },
    {
      key: "equipment",
      label: "主要设备运行",
      value: registry.status === "success" && plantStatus.total > 0 ? `${plantStatus.running} / ${plantStatus.total}` : null,
      missingReason: registry.status === "error" ? "设备清单暂不可用" : "读取中",
      ...(plantStatus.faults > 0 ? { severity: "major" as const } : plantStatus.offline > 0 ? { severity: "minor" as const } : {}),
      compare: [
        plantStatus.faults > 0 ? `${plantStatus.faults} 台故障` : null,
        plantStatus.offline > 0 ? `${plantStatus.offline} 台离线` : null,
        `${plant.onlineCount} / ${plant.devices.length} 在线`,
      ].filter(Boolean).join(" · "),
    },
  ];

  return (
    <PageSkeleton
      header={{
        title: "总览",
        description: `${site.displayName} · ${todayLabel(site.timezone)} · 站点时间 ${offsetLabel(site.timezone)}`,
        meta: <LiveIndicator mode={mode} />,
        actions: <OverviewLiveActions latestSampleAt={plant.latestSampleAt} timeZone={site.timezone} onRefresh={handleRefresh} />,
      }}
      {...(status ? { status: { tone: status.tone, text: status.text } } : {})}
      metrics={metrics}
      asideFrom="5xl"
      main={(
        <>
          <DataGapBanner siteId={site.id} timeZone={site.timezone} context="overview" />
          <AttentionPanel siteId={site.id} timeZone={site.timezone} items={items} sources={sources} />
          <TodayAgainstYesterday metric={search.metric ?? "electricityKWh"} onMetricChange={handleMetricChange} />
        </>
      )}
      aside={(
        <>
          <PlantNowPanel plant={plant} registryState={registry.status} today={comparison.data?.today ?? null} siteId={site.id} timeZone={site.timezone} />
          <SavingsPanel siteId={site.id} timeZone={site.timezone} />
        </>
      )}
    />
  );
}
