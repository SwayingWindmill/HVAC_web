import { formatDecimal } from '@/lib/operator-format';

/** One hue per measure, on its card dot, its trend line and its share of the month; four is more than a Site runs at once. */
export const MEASURE_COLORS = [
  { chart: 'var(--chart-1)', fill: 'bg-chart-1' },
  { chart: 'var(--chart-2)', fill: 'bg-chart-2' },
  { chart: 'var(--chart-3)', fill: 'bg-chart-3' },
  { chart: 'var(--chart-4)', fill: 'bg-chart-4' },
] as const;
/** Past four measures the rest share grey, so no two measures ever wear the same hue. */
export const OTHERS_COLOR = { chart: 'var(--chart-5)', fill: 'bg-chart-5' } as const;
export type MeasureColor = (typeof MEASURE_COLORS)[number] | typeof OTHERS_COLOR;

/** The first measures in list order keep a hue each; when there are more than four, the fourth slot goes grey for the rest. */
export function measureColors(ids: readonly string[]): ReadonlyMap<string, MeasureColor> {
  const own = ids.length > MEASURE_COLORS.length ? MEASURE_COLORS.length - 1 : MEASURE_COLORS.length;
  return new Map(ids.map((id, index) => [id, index < own ? MEASURE_COLORS[index] : OTHERS_COLOR]));
}

/** Seven-figure amounts read as 万 so they fit a card or a line of text. */
export const money = (value: number) => (Math.abs(value) >= 1_000_000 ? `${formatDecimal(value / 10_000, 1)}万` : formatDecimal(value, 0));
