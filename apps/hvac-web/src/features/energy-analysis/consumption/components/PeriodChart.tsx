import { TriangleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { BrandMark } from "@/components/brand-mark";
import { InfoTip } from "@/components/info-tip";
import { MetricTabsChartCard, type MetricTab } from "@/components/metric-tabs-chart-card";
import { Button } from "@/components/ui/button";
import { ComposedChart } from "@/components/ui/composed-chart";
import { useAssistantPanel } from "@/features/assistant/assistant-panel-store";
import type { PeriodCode, TouCost } from "@/features/tariff/tariff-model";
import { formatDecimal } from "@/lib/operator-format";
import {
  copUnavailableText,
  explainQuestion,
  missingMetersText,
  relativeChange,
  type BucketComparison,
  type Granularity,
} from "../model";
import type { useEnergyComparison } from "../query";

/** The metrics read bucket by bucket over the period. */
type EnergyMetric = "electricityKWh" | "coolingKWh" | "cop";
/** The anchor card's tabs: the period's energy metrics, and load, which always reads today, tomorrow and this month. */
export type ConsumptionMetric = EnergyMetric | "load";
export type Comparison = NonNullable<ReturnType<typeof useEnergyComparison>["data"]>;

/** Each bucket as the owner priced it, the previous period's lined up with the current one's. */
export interface Pricing {
  readonly current: TouCost;
  readonly previous: TouCost;
  readonly byLabel: ReadonlyMap<string, TouCost>;
  readonly previousByLabel: ReadonlyMap<string, TouCost>;
  readonly codes: readonly PeriodCode[];
}

export const GRANULARITY_COPY: Readonly<Record<Granularity, {
  readonly detailTitle: string;
  readonly bucketHeader: string;
  readonly peakLabel: string;
  readonly averageLabel: string;
  readonly coolingAverageLabel: string;
  readonly incompleteScope: string;
  readonly crossGapNote: string;
}>> = {
  hour: {
    detailTitle: "逐时明细",
    bucketHeader: "时段",
    peakLabel: "用电最高时段",
    averageLabel: "每小时平均",
    coolingAverageLabel: "每小时平均供冷",
    incompleteScope: "所选时段内部分小时",
    crossGapNote: "期间内另有跨缺口恢复电量已计入上方总量与分时电费，不摊入逐时明细",
  },
  day: {
    detailTitle: "每日明细",
    bucketHeader: "日期",
    peakLabel: "最高用电日",
    averageLabel: "日均用电",
    coolingAverageLabel: "日均供冷",
    incompleteScope: "所选时段内部分日期",
    crossGapNote: "期间内另有跨缺口恢复电量已计入上方总量与分时电费，不摊入每日明细",
  },
  month: {
    detailTitle: "每月明细",
    bucketHeader: "月份",
    peakLabel: "最高用电月",
    averageLabel: "月均用电",
    coolingAverageLabel: "月均供冷",
    incompleteScope: "所选时段内部分月份",
    crossGapNote: "",
  },
};

const CHART_TITLE: Readonly<Record<Granularity, Readonly<Record<EnergyMetric, string>>>> = {
  hour: { electricityKWh: "每小时空调用电", coolingKWh: "每小时供冷量", cop: "逐时综合能效走势" },
  day: { electricityKWh: "每日空调用电", coolingKWh: "每日供冷量", cop: "每日综合能效走势" },
  month: { electricityKWh: "每月空调用电", coolingKWh: "每月供冷量", cop: "每月综合能效走势" },
};

/**
 * The chart's unit for the selected metric. Large buckets step up (kWh → MWh) so the y-axis keeps
 * short ticks instead of clipping seven-digit labels.
 */
function chartUnit(metric: EnergyMetric, largest: number): { readonly divisor: number; readonly unit: string } {
  if (metric === "cop") return { divisor: 1, unit: "COP" };
  return largest >= 10_000 ? { divisor: 1000, unit: "MWh" } : { divisor: 1, unit: "kWh" };
}

const COMPARE_KEY: Readonly<Record<EnergyMetric, string>> = {
  electricityKWh: "previousElectricityKWh", coolingKWh: "previousCoolingKWh", cop: "previousCop",
};

/** Energy in kWh, or in MWh once `scale` (the largest figure shown beside it) reaches 10,000 kWh. */
function energy(value: number | null, scale = value ?? 0): { value: string | null; unit: string } {
  if (value === null) return { value: null, unit: "kWh" };
  return scale >= 10_000 ? { value: formatDecimal(value / 1000, 2), unit: "MWh" } : { value: formatDecimal(value, 1), unit: "kWh" };
}

function Warn({ children, title }: { readonly children: ReactNode; readonly title?: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-warning-text" title={title}>
      <TriangleAlert className="size-3 shrink-0" aria-hidden="true" />
      <span className="truncate">{children}</span>
    </span>
  );
}

function Fact({ label, at, value }: { readonly label: string; readonly at?: string; readonly value: string }) {
  return (
    <span className="whitespace-nowrap @max-2xl/main:hidden">
      {label} {at ? <span className="font-medium text-foreground">{at}</span> : null} <span className="tabular-nums">{value}</span>
    </span>
  );
}

function peakOf<T>(entries: readonly T[], value: (entry: T) => number): T | null {
  return entries.reduce<T | null>((best, entry) => (best === null || value(entry) > value(best) ? entry : best), null);
}

/**
 * The page's anchor: three metric tabs (electricity, cooling, efficiency) that each answer
 * "how much, compared with the same span before", driving one bar chart of the period bucket by bucket with
 * the span before marked over each bar, and the load tab, which brings its own curve. The estimated cost has
 * its own card beside the chart.
 */
export function PeriodChart({ comparison, previousLabel, metric, onMetricChange, timeZone, load, showTodayPrefix = false }: {
  readonly comparison: Comparison;
  readonly previousLabel: string;
  readonly metric: ConsumptionMetric;
  readonly onMetricChange: (metric: ConsumptionMetric) => void;
  readonly timeZone: string;
  readonly load: MetricTab<"load">;
  readonly showTodayPrefix?: boolean;
}) {
  const { current, previous, buckets } = comparison;
  const granularity = current.granularity;
  const copy = GRANULARITY_COPY[granularity];
  const explain = useAssistantPanel((state) => state.explain);
  // The bucket 分析 asks about: the one clicked, else the period's highest. A running bucket holds partial energy, so it is not offered.
  const [picked, setPicked] = useState<string | null>(null);
  const explainable = (bucket: BucketComparison) => bucket.complete && bucket.electricityKWh !== null;
  const explained = buckets.find((bucket) => bucket.label === picked && explainable(bucket))
    ?? buckets.find((bucket) => bucket.label === current.peak?.label && explainable(bucket));
  // One unit for both energies, so electricity and cooling read side by side.
  const scale = Math.max(current.electricityKWh ?? 0, current.coolingKWh ?? 0);
  const electricity = energy(current.electricityKWh, scale);
  const cooling = energy(current.coolingKWh, scale);
  const previousEnergy = (value: number | null) => { const shown = energy(value, scale); return `${previousLabel} ${shown.value ?? "—"}${shown.value ? ` ${shown.unit}` : ""}`; };
  const missing = missingMetersText(current.missingMeters);
  const missingAll = current.missingMeters.join("、");

  // The running bucket holds partial values: drawn hatched apart from the complete ones.
  const split = (bucket: BucketComparison, key: string, value: number | null) =>
    bucket.complete ? { [key]: value } : { [`${key}Partial`]: value };
  const data = buckets.map((bucket) => {
    const roundedCop = bucket.cop === null ? null : Number(bucket.cop.toFixed(2));
    return {
      label: bucket.label,
      previousElectricityKWh: bucket.previousElectricityKWh,
      previousCoolingKWh: bucket.previousCoolingKWh,
      previousCop: bucket.previousCop === null ? null : Number(bucket.previousCop.toFixed(2)),
      copLine: roundedCop,
      ...split(bucket, "electricityKWh", bucket.electricityKWh),
      ...split(bucket, "coolingKWh", bucket.coolingKWh),
      ...split(bucket, "cop", roundedCop),
    };
  });

  const electricityCaption = current.missingMeters.length > 0
    ? <Warn title={`不完整，缺 ${missingAll}`}>不完整，缺 {missing}</Warn>
    : current.incompleteBuckets > 0
      ? <Warn>部分时段电表不完整</Warn>
      : previousEnergy(previous.electricityKWh);
  const copCaption = current.cop === null
    ? copUnavailableText(current.copUnavailableReason, current.missingMeters)
    : current.missingMeters.length > 0 || current.incompleteBuckets > 0
      ? <Warn title={current.missingMeters.length > 0 ? `缺 ${missingAll}，综合能效可能偏高` : undefined}>能效可能偏高</Warn>
      : `${previousLabel} ${previous.cop === null ? "—" : formatDecimal(previous.cop, 2)}`;

  const copLabel = showTodayPrefix ? "今日综合能效" : "综合能效";
  const numberAt = (row: Record<string, unknown>, key: string): number | null => { const value = row[key]; return typeof value === "number" ? value : null; };
  const activeKey: EnergyMetric = metric === "cop" ? "cop" : metric === "coolingKWh" ? "coolingKWh" : "electricityKWh";
  const activeAxisUnit = chartUnit(
    activeKey,
    Math.max(
      0,
      ...data.flatMap((row: Record<string, unknown>) =>
        [activeKey, `${activeKey}Partial`, COMPARE_KEY[activeKey]].map((key) => numberAt(row, key) ?? 0),
      ),
    ),
  );
  const copFacts = (() => {
    const values = current.rows.map((row) => row.cop).filter((value): value is number => value !== null);
    return values.length > 0 ? <Fact label="波动范围" value={`${formatDecimal(Math.min(...values), 2)} – ${formatDecimal(Math.max(...values), 2)} COP`} /> : null;
  })();

  const makeFacts = (targetKey: EnergyMetric): ReactNode => {
    if (targetKey === "electricityKWh") {
      const metered = current.rows.filter((row) => row.electricityKWh !== null);
      return (
        <>
          {current.peak ? <Fact label={copy.peakLabel} at={current.peak.label} value={`${formatDecimal(current.peak.electricityKWh!, 1)} kWh`} /> : null}
          {metered.length > 0 ? <Fact label={copy.averageLabel} value={`${formatDecimal(metered.reduce((sum, row) => sum + row.electricityKWh!, 0) / metered.length, 1)} kWh`} /> : null}
        </>
      );
    }
    if (targetKey === "coolingKWh") {
      const metered = current.rows.filter((row) => row.coolingKWh !== null);
      const peak = peakOf(metered, (row) => row.coolingKWh ?? 0);
      return (
        <>
          {peak ? <Fact label="最高供冷" at={peak.label} value={`${formatDecimal(peak.coolingKWh!, 1)} kWh`} /> : null}
          {metered.length > 0 ? <Fact label={copy.coolingAverageLabel} value={`${formatDecimal(metered.reduce((sum, row) => sum + (row.coolingKWh ?? 0), 0) / metered.length, 1)} kWh`} /> : null}
        </>
      );
    }
    return copFacts;
  };

  const renderChartHeader = (targetKey: EnergyMetric, unitText: string) => (
    <>
      <span className="shrink-0 font-semibold">{CHART_TITLE[granularity][targetKey]}</span>
      <span className="shrink-0 text-xs text-muted-foreground">{unitText}</span>
      <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {makeFacts(targetKey)}
        {current.crossGapElectricityKWh > 0 ? (
          <span className="flex items-center gap-1 whitespace-nowrap text-foreground">
            跨缺口电量 <span className="font-medium tabular-nums">{formatDecimal(current.crossGapElectricityKWh, 1)} kWh</span>
            <InfoTip>累计读数间隔超过 1 小时的恢复电量：计入期间总量与电费，不摊入逐时或每日曲线</InfoTip>
          </span>
        ) : null}
        {current.excludedIntervals > 0 ? (
          <span className="flex items-center gap-1 whitespace-nowrap text-warning-text">
            <TriangleAlert className="size-3.5" aria-hidden="true" />
            缺 {current.excludedIntervals} 段数据
            <InfoTip>电表读数可疑或无效的时段不计入合计</InfoTip>
          </span>
        ) : null}
        {explained ? (
          <Button variant="outline" size="sm" className="h-7 gap-1.5" onClick={() => explain(explainQuestion(explained, granularity, timeZone))}>
            <BrandMark className="size-3.5 text-primary" />
            分析 {explained.label}
          </Button>
        ) : null}
      </span>
    </>
  );

  const copPanel = (
    <>
      <div className="flex min-h-7 items-center gap-2.5 text-sm">{renderChartHeader("cop", "COP")}</div>
      {data.length === 0 ? (
        <div className="text-muted-foreground grid h-[340px] place-items-center text-sm">所选时段暂无计量数据</div>
      ) : (
        <ComposedChart
          data={data}
          xKey="label"
          series={[
            { key: "previousCop", label: previousLabel, type: "line", color: "var(--muted-foreground)", dashed: true },
            { key: "copLine", label: copLabel, type: "line", color: "var(--chart-1)", dots: true },
          ]}
          showGrid
          showYAxis
          showLegend
          yDomain="auto"
          yFormatter={(value) => formatDecimal(value, 2)}
          onPointClick={(index) => setPicked(buckets[index]?.label ?? null)}
          animate={false}
          className="h-[340px]"
        />
      )}
    </>
  );

  const metrics: MetricTab<EnergyMetric>[] = [
    {
      key: "electricityKWh", label: showTodayPrefix ? "今日空调用电" : "空调用电", compareKey: "previousElectricityKWh", partialKey: "electricityKWhPartial",
      value: electricity.value, unit: electricity.unit, fractionDigits: 1, invertDelta: true,
      delta: relativeChange(current.electricityKWh, previous.electricityKWh),
      caption: electricityCaption,
    },
    {
      key: "coolingKWh", label: showTodayPrefix ? "今日供冷量" : "供冷量", compareKey: "previousCoolingKWh", partialKey: "coolingKWhPartial",
      value: cooling.value, unit: cooling.unit, fractionDigits: 1, neutralDelta: true,
      delta: relativeChange(current.coolingKWh, previous.coolingKWh), caption: previousEnergy(previous.coolingKWh),
    },
    {
      key: "cop", label: copLabel, compareKey: "previousCop", partialKey: "copPartial",
      info: "期间总供冷量 ÷ 期间总空调用电（按有配对读数的时段合计）。冷机待机、低负荷、温差不确定度过大或读数超出合理范围时不计算。",
      value: current.cop === null ? null : formatDecimal(current.cop, 2),
      ...(current.cop === null ? {} : { unit: "COP" }),
      fractionDigits: 2,
      delta: relativeChange(current.cop, previous.cop),
      caption: copCaption,
      panel: copPanel,
    },
  ];
  const active = metrics.find((candidate) => candidate.key === metric) ?? metrics[0];
  const seriesKeys = [active.key, `${active.key}Partial`, COMPARE_KEY[active.key]];
  const axis = activeAxisUnit;
  const chartData = axis.divisor === 1 ? data : data.map((row: Record<string, unknown>) => ({
    ...row,
    ...Object.fromEntries(seriesKeys.flatMap((key) => { const value = numberAt(row, key); return value === null ? [] : [[key, value / axis.divisor]]; })),
  }));

  return (
    <MetricTabsChartCard
      role="region"
      aria-label="期间用能"
      data={chartData}
      xKey="label"
      selected={metric}
      onSelectedChange={onMetricChange}
      color="var(--chart-1)"
      compareColor="var(--muted-foreground)"
      compareLabel={previousLabel}
      chartType="bar"
      compareStyle="tick"
      onPointClick={(index) => setPicked(buckets[index]?.label ?? null)}
      showYAxis
      showLegend
      yDomain="zero"
      chartClassName="h-[340px]"
      empty="所选时段暂无计量数据"
      metrics={[...metrics, load]}
      chartTitle={renderChartHeader(active.key, axis.unit)}
    />
  );
}
