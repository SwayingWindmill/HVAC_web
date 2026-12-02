import * as React from "react"
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart as RechartsComposedChart,
  Line,
  ReferenceDot,
  ReferenceLine,
  Scatter,
  XAxis,
  YAxis,
} from "recharts"

import { cn } from "@/lib/utils"
import {
  HORIZONTAL_GRID,
  ChartContainer,
  ChartEmptySlotTooltip,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"

export interface ComposedSeries {
  /** Key in each data row. */
  key: string
  label: string
  /** "tick" draws a short level mark per bucket, e.g. the previous period over this period's bar. */
  type?: "area" | "line" | "bar" | "tick"
  /** Any CSS color. Defaults to chart-1 through chart-5 in order. */
  color?: string
  /** Plot against the right axis. */
  axis?: "left" | "right"
  /** Series with the same stackId stack on top of each other. */
  stackId?: string
  /** Rounds a stacked bar's top too, for a stack whose series never share a bucket. */
  rounded?: boolean
  /** Bars only: fill with a diagonal hatch instead of a solid color. */
  pattern?: "solid" | "hatched"
  /** Lines and areas only. */
  dashed?: boolean
  curve?: "monotone" | "linear" | "step"
  /** Lines only: draw a dot on every point. */
  dots?: boolean
  /** Mark the highest point of this series with a dot. */
  highlightMax?: boolean
}

export interface ReferenceLineSpec {
  /** Horizontal line at this y value. */
  y?: number
  /** Vertical line at this x value. */
  x?: string | number
  label?: string
  /** Any CSS color. Defaults to the muted foreground. */
  color?: string
  dashed?: boolean
  axis?: "left" | "right"
}

export interface ComposedChartProps
  extends Omit<React.ComponentProps<typeof ChartContainer>, "config" | "children"> {
  data: Record<string, unknown>[]
  /** Key of the x-axis value in each row. */
  xKey: string
  /** Numeric time axis keeps bucket spacing proportional and preserves gaps. */
  xType?: "category" | "number"
  xDomain?: readonly [number, number]
  series: ComposedSeries[]
  referenceLines?: ReferenceLineSpec[]
  showGrid?: boolean
  showYAxis?: boolean
  showLegend?: boolean
  showTooltip?: boolean
  xFormatter?: (value: unknown) => string
  yFormatter?: (value: number) => string
  rightYFormatter?: (value: number) => string
  barRadius?: number
  /** Upper bound for bar thickness so sparse hourly views stay proportional. */
  maxBarSize?: number
  /** Animate series after hydration and when their data changes. Respects reduced motion. */
  animate?: boolean
  animationDuration?: number
  /** "zero" starts the y-axis at 0; "auto" fits it to the data. */
  yDomain?: "zero" | "auto" | [number, number]
  /** Called with the row index under the pointer when the plot is clicked. */
  onPointClick?: (index: number) => void
}

const reducedMotionQuery = "(prefers-reduced-motion: reduce)"

function subscribeToReducedMotion(onChange: () => void) {
  const query = window.matchMedia(reducedMotionQuery)
  query.addEventListener("change", onChange)
  return () => query.removeEventListener("change", onChange)
}

function getReducedMotionSnapshot() {
  return window.matchMedia(reducedMotionQuery).matches
}

/** The server snapshot disables motion so hydration starts from identical markup. */
function getReducedMotionServerSnapshot() {
  return true
}

function defaultXFormatter(value: unknown) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) {
    const [y, m, d] = value.split("-").map(Number)
    return new Date(y!, m! - 1, d).toLocaleDateString("zh-CN", {
      month: "short",
      day: "numeric",
    })
  }
  return String(value)
}

const ComposedChart = React.memo(function ComposedChart({
  data,
  xKey,
  xType = "category",
  xDomain,
  series,
  referenceLines = [],
  showGrid = true,
  showYAxis = false,
  showLegend = false,
  showTooltip = true,
  xFormatter = defaultXFormatter,
  yFormatter,
  rightYFormatter,
  barRadius = 4,
  maxBarSize = 36,
  animate = false,
  animationDuration = 180,
  yDomain = "zero",
  onPointClick,
  className,
  ...props
}: ComposedChartProps) {
  const id = React.useId()
  const reducedMotion = React.useSyncExternalStore(
    subscribeToReducedMotion,
    getReducedMotionSnapshot,
    getReducedMotionServerSnapshot
  )
  const config = React.useMemo(
    () =>
      Object.fromEntries(
        series.map((s, index) => [
          s.key,
          { label: s.label, color: s.color ?? `var(--chart-${(index % 5) + 1})` },
        ])
      ) satisfies ChartConfig,
    [series]
  )
  const hasRightAxis = series.some((s) => s.axis === "right")
  const domain =
    yDomain === "auto" ? (["auto", "auto"] as const) : yDomain === "zero" ? undefined : yDomain

  const maxPoints = React.useMemo(
    () =>
      series
        .filter((s) => s.highlightMax)
        .map((s) => {
          let best: { x: unknown; y: number } | null = null
          for (const row of data) {
            const y = Number(row[s.key])
            if (Number.isFinite(y) && (!best || y > best.y)) best = { x: row[xKey], y }
          }
          return best ? { ...best, key: s.key, axis: s.axis ?? "left" } : null
        })
        .filter((p): p is NonNullable<typeof p> => p !== null),
    [data, series, xKey]
  )

  return (
    <ChartContainer
      data-slot="composed-chart"
      config={config}
      className={cn("aspect-auto h-64 w-full", className)}
      {...props}
    >
      <RechartsComposedChart
        data={data}
        margin={{ top: 8, right: hasRightAxis ? 0 : 8, bottom: 0, left: showYAxis ? 0 : 8 }}
        className={onPointClick ? "cursor-pointer" : undefined}
        onClick={onPointClick ? (state) => {
          const index = Number(state.activeTooltipIndex)
          if (Number.isInteger(index)) onPointClick(index)
        } : undefined}
      >
        <defs>
          {series.map((s) => (
            <React.Fragment key={s.key}>
              <linearGradient id={`${id}-fill-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={`var(--color-${s.key})`} stopOpacity={0.28} />
                <stop offset="95%" stopColor={`var(--color-${s.key})`} stopOpacity={0.02} />
              </linearGradient>
              <pattern
                id={`${id}-hatch-${s.key}`}
                patternUnits="userSpaceOnUse"
                width={6}
                height={6}
                patternTransform="rotate(45)"
              >
                <rect width={6} height={6} fill={`var(--color-${s.key})`} fillOpacity={0.15} />
                <rect width={2} height={6} fill={`var(--color-${s.key})`} />
              </pattern>
            </React.Fragment>
          ))}
        </defs>
        {showGrid ? <CartesianGrid {...HORIZONTAL_GRID} /> : null}
        <XAxis
          dataKey={xKey}
          type={xType}
          scale={xType === "number" ? "time" : undefined}
          domain={xDomain ? [xDomain[0], xDomain[1]] : undefined}
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          minTickGap={32}
          tickFormatter={xFormatter}
        />
        <YAxis
          yAxisId="left"
          domain={domain}
          hide={!showYAxis}
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          width={44}
          tickFormatter={yFormatter}
        />
        {hasRightAxis ? (
          <YAxis
            yAxisId="right"
            orientation="right"
            domain={domain}
            hide={!showYAxis}
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            width={44}
            tickFormatter={rightYFormatter ?? yFormatter}
          />
        ) : null}
        {showTooltip ? (
          <ChartTooltip
            cursor={xType === "number" ? { strokeDasharray: "3 3" } : false}
            content={(tooltipProps) => {
              const hasValue = tooltipProps.payload?.some(
                (entry) => entry.value !== null && entry.value !== undefined && Number.isFinite(Number(entry.value))
              )
              if (tooltipProps.active && !hasValue && tooltipProps.label !== undefined) {
                return <ChartEmptySlotTooltip label={xFormatter(tooltipProps.label)} />
              }
              return (
                <ChartTooltipContent
                  active={tooltipProps.active}
                  payload={tooltipProps.payload}
                  label={tooltipProps.label}
                  indicator="dot"
                  labelFormatter={(value) => xFormatter(value)}
                  formatter={(value, name, item) => {
                    const s = series.find((entry) => entry.key === name)
                    const fmt = s?.axis === "right" ? (rightYFormatter ?? yFormatter) : yFormatter
                    return (
                      <div className="flex w-full items-center gap-2">
                        <span
                          className="size-2 shrink-0 rounded-[2px]"
                          style={{ backgroundColor: item.color }}
                        />
                        <span className="text-muted-foreground flex-1">
                          {config[name as string]?.label ?? name}
                        </span>
                        <span className="font-mono font-medium tabular-nums">
                          {fmt ? fmt(Number(value)) : String(value)}
                        </span>
                      </div>
                    )
                  }}
                />
              )
            }}
          />
        ) : null}
        {showLegend ? <ChartLegend content={<ChartLegendContent />} /> : null}
        {series.map((s) => {
          const color = `var(--color-${s.key})`
          const common = {
            dataKey: s.key,
            yAxisId: s.axis ?? "left",
            stackId: s.stackId,
            isAnimationActive: animate && !reducedMotion,
            animationDuration,
            animationEasing: "ease-out" as const,
          }
          if (s.type === "bar") {
            return (
              <Bar
                key={s.key}
                {...common}
                maxBarSize={maxBarSize}
                fill={s.pattern === "hatched" ? `url(#${id}-hatch-${s.key})` : color}
                stroke={s.pattern === "hatched" ? color : undefined}
                strokeWidth={s.pattern === "hatched" ? 1 : 0}
                radius={s.stackId && !s.rounded ? 0 : barRadius}
              />
            )
          }
          if (s.type === "tick") {
            return (
              <Scatter
                key={s.key}
                dataKey={s.key}
                yAxisId={s.axis ?? "left"}
                isAnimationActive={false}
                shape={(point: { cx?: number; cy?: number }) =>
                  point.cx === undefined || point.cy === undefined || !Number.isFinite(point.cy) ? (
                    <g />
                  ) : (
                    <line x1={point.cx - 11} x2={point.cx + 11} y1={point.cy} y2={point.cy} stroke={color} strokeWidth={2} strokeLinecap="round" />
                  )
                }
              />
            )
          }
          if (s.type === "line") {
            return (
              <Line
                key={s.key}
                {...common}
                type={s.curve ?? "monotone"}
                stroke={color}
                strokeWidth={2}
                strokeDasharray={s.dashed ? "4 4" : undefined}
                dot={s.dots ? { r: 3, fill: color, strokeWidth: 0 } : false}
                activeDot={{ r: 4 }}
                connectNulls={false}
              />
            )
          }
          return (
            <Area
              key={s.key}
              {...common}
              type={s.curve ?? "monotone"}
              stroke={color}
              strokeWidth={2}
              strokeDasharray={s.dashed ? "4 4" : undefined}
              fill={`url(#${id}-fill-${s.key})`}
              dot={s.dots ? { r: 2.5, fill: color, strokeWidth: 0 } : false}
              activeDot={{ r: 4 }}
              connectNulls={false}
            />
          )
        })}
        {referenceLines.map((line, index) => (
          <ReferenceLine
            key={index}
            y={line.y}
            x={line.x}
            yAxisId={line.axis ?? "left"}
            stroke={line.color ?? "var(--muted-foreground)"}
            strokeDasharray={line.dashed === false ? undefined : "4 4"}
            label={
              line.label
                ? {
                    value: line.label,
                    position: line.y !== undefined ? "insideTopRight" : "insideTopLeft",
                    fill: line.color ?? "var(--muted-foreground)",
                    fontSize: 11,
                  }
                : undefined
            }
          />
        ))}
        {maxPoints.map((point) => (
          <ReferenceDot
            key={point.key}
            x={point.x as string | number}
            y={point.y}
            yAxisId={point.axis}
            r={4}
            fill={`var(--color-${point.key})`}
            stroke="var(--background)"
            strokeWidth={2}
          />
        ))}
      </RechartsComposedChart>
    </ChartContainer>
  )
})

export { ComposedChart }
