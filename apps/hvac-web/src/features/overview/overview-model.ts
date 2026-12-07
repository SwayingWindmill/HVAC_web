import type { PageStatusTone } from '../../components/hvac/page-skeleton-model.ts';
import type { SeverityLevel } from '../../lib/operator-format.ts';
import { siteSavingsRate, type SavingsTotals } from '../savings/savings-model.ts';

// What the overview says in its status row and under its big numbers. The overview answers one question
// (DESIGN.md §5.3, 态势总览): is this Site all right now, and what waits on the operator?

export interface AttentionSummaryItem {
  readonly level: SeverityLevel;
  readonly title: string;
}

const LEVEL_RANK: Readonly<Record<SeverityLevel, number>> = { critical: 0, major: 1, minor: 2, warning: 3, info: 4 };

/** Most severe first; equal severities keep their order, which the caller sorts newest first. */
export function bySeverity<T extends AttentionSummaryItem>(items: readonly T[]): T[] {
  return [...items].sort((left, right) => LEVEL_RANK[left.level] - LEVEL_RANK[right.level]);
}

/**
 * The one-line answer above the numbers. While the list is still loading nothing is said, so the page never
 * claims "all clear" before it knows; when a source failed the line says what could not be read.
 */
export function overviewStatus(
  items: readonly AttentionSummaryItem[],
  { pending, failed }: { readonly pending: boolean; readonly failed: readonly string[] },
): { readonly tone: PageStatusTone; readonly text: string } | null {
  if (pending) return null;
  const [worst] = bySeverity(items);
  if (!worst) {
    return failed.length > 0
      ? { tone: 'warning', text: `暂时无法读取${failed.join('、')}，无法确认是否有事项要处理` }
      : { tone: 'normal', text: '没有需要处理的事项' };
  }
  const urgent = items.filter((item) => item.level === 'critical').length;
  return {
    tone: worst.level,
    text: `${items.length} 项需要处理${urgent > 0 ? `，${urgent} 项紧急` : ''} · ${worst.title}`,
  };
}

/** The month's verified savings as the M&V owner totals them; only what the first strip cell needs to explain a gap. */
export interface MonthSavingsSource {
  readonly pending: boolean;
  readonly failed: boolean;
  readonly totals: Pick<SavingsTotals, 'days' | 'unpricedHours' | 'avoidedKWh' | 'avoidedCost' | 'plantKWh'> | undefined;
  /** Measures now in verification, with whether their baseline can be trusted. */
  readonly reporting: readonly { readonly baseline: { readonly trusted: boolean } | null }[];
}

export type MonthSavings =
  | {
    readonly state: 'verified';
    readonly avoidedCost: number;
    readonly avoidedKWh: number;
    /** Avoided electricity against what the plant would have used without the measures; null when nothing was used. */
    readonly rate: number | null;
    readonly days: number;
    readonly unpricedHours: number;
  }
  | { readonly state: 'pending' | 'none'; readonly reason: string };

/**
 * What the overview's first numbers say about this month's savings. A month nothing was verified in says why
 * (暂无 and the reason) instead of a zero, so a Site that never registered a measure never reads as saving nothing.
 */
export function monthSavings({ pending, failed, totals, reporting }: MonthSavingsSource): MonthSavings {
  if (pending) return { state: 'pending', reason: '读取中' };
  if (failed || totals === undefined) return { state: 'none', reason: '暂无，节能统计暂不可用' };
  if (totals.days > 0) {
    return {
      state: 'verified',
      avoidedCost: totals.avoidedCost,
      avoidedKWh: totals.avoidedKWh,
      rate: siteSavingsRate(totals),
      days: totals.days,
      unpricedHours: totals.unpricedHours,
    };
  }
  if (reporting.length === 0) return { state: 'none', reason: '暂无，还没有在统计的节能措施' };
  if (reporting.some((measure) => !measure.baseline?.trusted)) return { state: 'none', reason: '暂无，对比基线不可靠' };
  return { state: 'none', reason: '暂无，措施实施满 24 小时后次日出结果' };
}
