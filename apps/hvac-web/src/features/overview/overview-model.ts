import type { PageStatusTone } from '../../components/hvac/page-skeleton-model.ts';
import type { SeverityLevel } from '../../lib/operator-format.ts';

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
