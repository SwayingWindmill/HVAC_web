import * as React from "react"
import { createPortal } from "react-dom"
import uPlot from "uplot"
import "uplot/dist/uPlot.min.css"

import { cn } from "@/lib/utils"

// Canvas time-series chart for pages whose point counts make Recharts' SVG too slow
// (DESIGN.md 4.3.2). One unit per chart, one Y axis, nulls drawn as gaps, no entry
// animation. Colours are CSS colour strings or `var(--token)` and re-resolve when the
// theme class on <html> changes.

export interface TimeSeriesLine {
  readonly key: string
  readonly label: string
  /** `var(--chart-1)` or any CSS colour. */
  readonly color: string
  /** Never mutated; pass a new array to redraw. */
  readonly values: (number | null)[]
  readonly width?: number
  readonly dash?: readonly number[]
  /** 0–1 stroke opacity. */
  readonly opacity?: number
  /** "step" holds each value until the next one (setpoints); "smooth" is a monotone spline. */
  readonly curve?: "linear" | "smooth" | "step"
  /** 0–1 opacity of an area fill under the line. */
  readonly fill?: number
}

export interface TimeSeriesBand {
  readonly key: string
  readonly color: string
  readonly lower: (number | null)[]
  readonly upper: (number | null)[]
  /** 0–1 fill opacity. */
  readonly opacity?: number
}

export interface TimeSeriesRegion {
  readonly key: string
  readonly fromMs: number
  readonly toMs: number
  readonly color: string
  readonly opacity?: number
}

export interface TimeSeriesMark {
  readonly key: string
  readonly atMs: number
  readonly color: string
  readonly dash?: readonly number[]
  readonly opacity?: number
  readonly label?: string
}

export interface TimeSeriesCanvasProps {
  /** Bucket start instants in ms, ascending. Every line and band has one value per instant. */
  readonly x: number[]
  readonly lines: readonly TimeSeriesLine[]
  readonly bands?: readonly TimeSeriesBand[]
  readonly regions?: readonly TimeSeriesRegion[]
  /** Vertical marks, drawn as hairlines across the plot. */
  readonly marks?: readonly TimeSeriesMark[]
  /** Horizontal limit lines. */
  readonly limits?: ReadonlyArray<{ readonly key: string; readonly y: number; readonly color: string; readonly dash?: readonly number[] }>
  readonly xDomain: readonly [number, number]
  /** "zero" pins the axis floor at 0 for quantities that cannot go negative. */
  readonly yDomain?: "auto" | "zero"
  /** IANA zone the x ticks align to (the site's). */
  readonly timeZone: string
  readonly formatX: (ms: number) => string
  readonly formatY: (value: number) => string
  /** Fixed x ticks in ms; otherwise uPlot spaces them. */
  readonly xTicks?: readonly number[]
  readonly height: number
  readonly yAxisWidth?: number
  /**
   * Shared hover instant. Charts reading the same store draw their crosshair together;
   * the chart under the pointer writes to it through `onHover`.
   */
  readonly cursorStore?: {
    readonly subscribe: (listener: () => void) => () => void
    readonly getSnapshot: () => number | null
  }
  /** Called with the hovered bucket instant, or null when the pointer leaves. */
  readonly onHover?: (atMs: number | null) => void
  /** Tooltip body for the hovered bucket index; null hides it. */
  readonly renderTooltip?: (index: number) => React.ReactNode
  readonly className?: string
  readonly "aria-label"?: string
}

const PLOT_PAD_TOP = 8
const stepped = uPlot.paths.stepped!({ align: 1 })
const smooth = uPlot.paths.spline!()
const AXIS_FONT = "12px ui-sans-serif, system-ui, sans-serif"

// Resolves `var(--token)` against the element and normalises any CSS colour to one
// canvas understands, so alpha can be applied without colour-mix support in canvas.
function createColorResolver(el: HTMLElement) {
  const styles = getComputedStyle(el)
  const probe = document.createElement("canvas").getContext("2d")
  const cache = new Map<string, string>()
  const resolve = (color: string): string => {
    const hit = cache.get(color)
    if (hit) return hit
    const match = /^var\((--[\w-]+)\)$/.exec(color.trim())
    const raw = match ? styles.getPropertyValue(match[1]).trim() || "#888" : color
    let normalised = raw
    if (probe) {
      probe.fillStyle = "#000"
      probe.fillStyle = raw
      normalised = String(probe.fillStyle)
    }
    cache.set(color, normalised)
    return normalised
  }
  const withAlpha = (color: string, alpha: number): string => {
    const base = resolve(color)
    const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(base)
    if (hex) {
      return `rgba(${parseInt(hex[1], 16)}, ${parseInt(hex[2], 16)}, ${parseInt(hex[3], 16)}, ${alpha})`
    }
    const rgba = /^rgba?\(([^)]+)\)$/.exec(base)
    if (rgba) {
      const [r, g, b, a = "1"] = rgba[1].split(",").map((part) => part.trim())
      return `rgba(${r}, ${g}, ${b}, ${Number(a) * alpha})`
    }
    return base
  }
  return { resolve, withAlpha }
}

function useThemeVersion(): number {
  const [version, setVersion] = React.useState(0)
  React.useEffect(() => {
    const root = document.documentElement
    // ThemeGate toggles a transient `theme-switching` class too; only the theme itself counts.
    const themeOf = () => `${root.classList.contains("dark")}|${root.dataset.theme ?? ""}`
    let last = themeOf()
    const observer = new MutationObserver(() => {
      const next = themeOf()
      if (next === last) return
      last = next
      setVersion((v) => v + 1)
    })
    observer.observe(root, { attributes: true, attributeFilter: ["class", "data-theme"] })
    return () => observer.disconnect()
  }, [])
  return version
}

interface HoverState {
  readonly index: number
  readonly left: number
  readonly top: number
}

function createHoverStore() {
  let current: HoverState | null = null
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set: (next: HoverState | null) => {
      if (next === current || (next && current && next.index === current.index && next.left === current.left)) return
      current = next
      for (const listener of listeners) listener()
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

type HoverStore = ReturnType<typeof createHoverStore>

function Tooltip({
  store,
  host,
  plotWidth,
  render,
}: {
  readonly store: HoverStore
  readonly host: HTMLElement | null
  readonly plotWidth: number
  readonly render: (index: number) => React.ReactNode
}) {
  const hover = React.useSyncExternalStore(store.subscribe, store.get, store.get)
  if (!hover || !host) return null
  const body = render(hover.index)
  if (body === null) return null
  const flip = hover.left > plotWidth * 0.6
  return createPortal(
    <div
      className="pointer-events-none absolute z-10"
      style={{
        top: Math.max(0, hover.top - 12),
        left: hover.left,
        transform: flip ? "translateX(calc(-100% - 12px))" : "translateX(12px)",
      }}
    >
      {body}
    </div>,
    host,
  )
}

/** Data arrays in uPlot's column layout: x, then band lower/upper pairs, then lines. */
function toAlignedData(props: TimeSeriesCanvasProps): uPlot.AlignedData {
  const bandColumns = (props.bands ?? []).flatMap((band) => [band.lower, band.upper])
  return [props.x, ...bandColumns, ...props.lines.map((line) => line.values)]
}

export const TimeSeriesCanvas = React.memo(function TimeSeriesCanvas(props: TimeSeriesCanvasProps) {
  const {
    lines,
    bands = [],
    regions = [],
    marks = [],
    limits = [],
    xDomain,
    yDomain = "auto",
    timeZone,
    formatX,
    formatY,
    xTicks,
    height,
    yAxisWidth = 48,
    cursorStore,
    renderTooltip,
    className,
  } = props
  const hostRef = React.useRef<HTMLDivElement>(null)
  const plotRef = React.useRef<uPlot | null>(null)
  const propsRef = React.useRef(props)
  propsRef.current = props
  const [hoverStore] = React.useState(createHoverStore)
  const [overEl, setOverEl] = React.useState<HTMLElement | null>(null)
  const [plotWidth, setPlotWidth] = React.useState(0)
  const themeVersion = useThemeVersion()

  // Structure (series list, colours, overlays, theme) rebuilds the plot; data alone only re-sets.
  const structureKey = JSON.stringify({
    lines: lines.map(({ values: _values, ...rest }) => rest),
    bands: bands.map(({ lower: _l, upper: _u, ...rest }) => rest),
    regions,
    marks,
    limits,
    xDomain,
    yDomain,
    timeZone,
    xTicks,
    height,
    yAxisWidth,
    themeVersion,
  })

  React.useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return
    const { resolve, withAlpha } = createColorResolver(host)
    const axisText = resolve("var(--muted-foreground)")
    const grid = resolve("var(--chart-grid)")
    const axisLine = resolve("var(--chart-axis)")

    // Bands first so their fill sits under the lines.
    const series: uPlot.Series[] = [{}]
    const bandDefs: uPlot.Band[] = []
    for (const band of bands) {
      const lowerIdx = series.length
      series.push({ stroke: "transparent", width: 0, points: { show: false }, spanGaps: false })
      series.push({ stroke: "transparent", width: 0, points: { show: false }, spanGaps: false })
      bandDefs.push({ series: [lowerIdx + 1, lowerIdx], fill: withAlpha(band.color, band.opacity ?? 0.12) })
    }
    for (const line of lines) {
      const stroke = line.opacity !== undefined ? withAlpha(line.color, line.opacity) : resolve(line.color)
      series.push({
        label: line.label,
        stroke,
        width: line.width ?? 2,
        dash: line.dash ? [...line.dash] : undefined,
        fill: line.fill ? withAlpha(line.color, line.fill) : undefined,
        paths: line.curve === "step" ? stepped : line.curve === "smooth" ? smooth : undefined,
        spanGaps: false,
        points: { show: false },
      })
    }

    let pointerInside = false
    const drawOverlays = (u: uPlot) => {
      const ctx = u.ctx
      const { left, top, width, height: h } = u.bbox
      ctx.save()
      ctx.beginPath()
      ctx.rect(left, top, width, h)
      ctx.clip()
      for (const region of regions) {
        const x0 = u.valToPos(Math.max(region.fromMs, xDomain[0]), "x", true)
        const x1 = u.valToPos(Math.min(region.toMs, xDomain[1]), "x", true)
        if (x1 <= x0) continue
        ctx.fillStyle = withAlpha(region.color, region.opacity ?? 0.11)
        ctx.fillRect(x0, top, x1 - x0, h)
      }
      const pxr = uPlot.pxRatio
      for (const limit of limits) {
        const y = Math.round(u.valToPos(limit.y, "y", true)) + 0.5
        ctx.strokeStyle = resolve(limit.color)
        ctx.lineWidth = pxr
        ctx.setLineDash(limit.dash ? limit.dash.map((d) => d * pxr) : [])
        ctx.beginPath()
        ctx.moveTo(left, y)
        ctx.lineTo(left + width, y)
        ctx.stroke()
      }
      for (const mark of marks) {
        if (mark.atMs < xDomain[0] || mark.atMs > xDomain[1]) continue
        const x = Math.round(u.valToPos(mark.atMs, "x", true)) + 0.5
        ctx.strokeStyle = mark.opacity !== undefined ? withAlpha(mark.color, mark.opacity) : resolve(mark.color)
        ctx.lineWidth = pxr
        ctx.setLineDash(mark.dash ? mark.dash.map((d) => d * pxr) : [])
        ctx.beginPath()
        ctx.moveTo(x, top)
        ctx.lineTo(x, top + h)
        ctx.stroke()
        if (mark.label) {
          ctx.setLineDash([])
          ctx.fillStyle = axisText
          ctx.font = `${11 * pxr}px ui-sans-serif, system-ui, sans-serif`
          ctx.textAlign = "center"
          ctx.textBaseline = "bottom"
          ctx.fillText(mark.label, x, top - 2 * pxr)
        }
      }
      ctx.restore()
    }

    const opts: uPlot.Options = {
      width: Math.max(1, host.clientWidth),
      height,
      padding: [PLOT_PAD_TOP + (marks.some((m) => m.label) ? 10 : 0), 12, 0, 0],
      ms: 1,
      tzDate: (ms) => uPlot.tzDate(new Date(ms), timeZone),
      legend: { show: false },
      series,
      bands: bandDefs,
      scales: {
        x: { time: true, range: () => [xDomain[0], xDomain[1]] },
        y: {
          range: (_u, min, max) => {
            if (min === null || max === null || !Number.isFinite(min) || !Number.isFinite(max)) return [0, 1]
            const lo = yDomain === "zero" ? Math.min(0, min) : min
            const span = max - lo || Math.abs(max) || 1
            return uPlot.rangeNum(yDomain === "zero" ? lo : lo - span * 0.05, max + span * 0.05, 0.1, true)
          },
        },
      },
      axes: [
        {
          stroke: axisText,
          font: AXIS_FONT,
          grid: { show: false },
          ticks: { show: false },
          border: { show: true, stroke: axisLine, width: 1 },
          space: 72,
          gap: 10,
          size: 28,
          splits: xTicks ? () => [...xTicks] : undefined,
          // A label centred on the right edge would be cut off; leave that tick unlabelled.
          values: (u, splits) =>
            splits.map((ms) => (u.valToPos(ms, "x") > u.bbox.width / uPlot.pxRatio - 18 ? null : propsRef.current.formatX(ms))),
        },
        {
          stroke: axisText,
          font: AXIS_FONT,
          size: yAxisWidth,
          gap: 6,
          grid: { stroke: grid, width: 1 },
          ticks: { show: false },
          space: 36,
          values: (_u, splits) => splits.map((v) => propsRef.current.formatY(v)),
        },
      ],
      cursor: {
        x: true,
        y: false,
        points: { show: false },
        drag: { x: false, y: false, setScale: false },
      },
      hooks: {
        drawClear: [(u) => {
          // Regions sit under the series; marks and limits are cheap enough to draw here too.
          drawOverlays(u)
        }],
        setCursor: [(u) => {
          const idx = u.cursor.idx
          const left = u.cursor.left ?? -1
          if (idx === null || idx === undefined || left < 0) {
            hoverStore.set(null)
            if (pointerInside) propsRef.current.onHover?.(null)
            return
          }
          // Only the chart under the pointer shows a tooltip and reports the hover.
          if (!pointerInside) {
            hoverStore.set(null)
            return
          }
          hoverStore.set({ index: idx, left, top: u.cursor.top !== undefined && u.cursor.top >= 0 ? u.cursor.top : 0 })
          propsRef.current.onHover?.(propsRef.current.x[idx] ?? null)
        }],
      },
    }

    const initialData = toAlignedData(propsRef.current)
    const plot = new uPlot(opts, initialData, host)
    drawnData.current = initialData
    const onEnter = () => { pointerInside = true }
    const onLeave = () => {
      pointerInside = false
      hoverStore.set(null)
      propsRef.current.onHover?.(null)
    }
    plot.over.addEventListener("mouseenter", onEnter)
    plot.over.addEventListener("mouseleave", onLeave)

    // Follow a hover that started in another chart or lane.
    const followStore = () => {
      if (pointerInside || !cursorStore) return
      const at = cursorStore.getSnapshot()
      if (at === null || at < xDomain[0] || at > xDomain[1]) {
        plot.setCursor({ left: -10, top: -10 })
        return
      }
      plot.setCursor({ left: plot.valToPos(at, "x"), top: 0 })
    }
    const unsubscribe = cursorStore?.subscribe(followStore)
    plotRef.current = plot
    setOverEl(plot.over)
    setPlotWidth(plot.bbox.width / uPlot.pxRatio)

    const resize = new ResizeObserver(() => {
      const width = Math.max(1, host.clientWidth)
      if (width !== plot.width) {
        plot.setSize({ width, height })
        setPlotWidth(plot.bbox.width / uPlot.pxRatio)
      }
    })
    resize.observe(host)
    return () => {
      unsubscribe?.()
      plot.over.removeEventListener("mouseenter", onEnter)
      plot.over.removeEventListener("mouseleave", onLeave)
      resize.disconnect()
      plot.destroy()
      plotRef.current = null
      hoverStore.set(null)
    }
    // structureKey stands in for every structural input read above.
  }, [structureKey])

  // Tick labels read the formatters through propsRef; a new formatter only needs the axes redrawn.
  React.useLayoutEffect(() => {
    plotRef.current?.redraw(false, true)
  }, [formatX, formatY])

  // New column arrays re-set the data without rebuilding; the build above already drew the first set.
  const drawnData = React.useRef<uPlot.AlignedData | null>(null)
  React.useLayoutEffect(() => {
    const plot = plotRef.current
    if (!plot) return
    const next = toAlignedData(propsRef.current)
    const prev = drawnData.current
    drawnData.current = next
    if (!prev) return
    if (prev.length === next.length && prev.every((column, index) => column === next[index])) return
    plot.setData(next, true)
  }, [props.x, props.lines, props.bands])

  return (
    <div
      ref={hostRef}
      role="img"
      aria-label={props["aria-label"]}
      data-slot="time-series-canvas"
      className={cn("relative w-full [&_.u-cursor-x]:border-[var(--chart-now)]", className)}
      style={{ height }}
    >
      {renderTooltip ? <Tooltip store={hoverStore} host={overEl} plotWidth={plotWidth} render={renderTooltip} /> : null}
    </div>
  )
})

/** Tooltip shell matching `ChartTooltipContent`. */
export function TimeSeriesTooltipCard({ title, children, className }: {
  readonly title: React.ReactNode
  readonly children: React.ReactNode
  readonly className?: string
}) {
  return (
    <div className={cn("grid min-w-40 gap-1.5 rounded-lg border bg-popover px-2.5 py-2 text-xs text-popover-foreground shadow-md", className)}>
      <p className="font-medium tabular-nums">{title}</p>
      {children}
    </div>
  )
}
