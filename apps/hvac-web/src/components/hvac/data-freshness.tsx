import { useEffect, useState } from 'react';
import { SeverityMark } from '@/components/severity-mark';
import { formatCompactTime } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { classifyFreshness, formatFreshnessAge, freshnessTickMs } from './data-freshness-model';

export interface DataFreshnessProps {
  /** When the shown data was observed (ISO string, epoch ms or Date). */
  readonly observedAt: string | number | Date | null | undefined;
  /** The page's refresh interval; older data than this plus the grace period turns stale. */
  readonly refreshIntervalMs: number;
  readonly graceMs?: number;
  /** Site time zone for the clock text. */
  readonly timeZone: string;
  /** Fixed clock for tests and screenshots; by default the label re-checks itself on a timer. */
  readonly now?: number;
  readonly className?: string;
}

function useTicker(intervalMs: number, fixed: number | undefined): number {
  const [now, setNow] = useState(() => fixed ?? Date.now());
  useEffect(() => {
    if (fixed !== undefined) return;
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs, fixed]);
  return fixed ?? now;
}

/** "数据 23:29": quiet while fresh, warm with ● and the age once older than the refresh interval. */
export function DataFreshness({ observedAt, refreshIntervalMs, graceMs, timeZone, now: fixedNow, className }: DataFreshnessProps) {
  const now = useTicker(freshnessTickMs(refreshIntervalMs), fixedNow);
  const verdict = classifyFreshness(observedAt, now, refreshIntervalMs, graceMs);
  const iso = observedAt instanceof Date ? observedAt.toISOString() : typeof observedAt === 'number' ? new Date(observedAt).toISOString() : observedAt ?? undefined;
  const clock = verdict.state === 'missing' ? '—' : formatCompactTime(iso, timeZone, now);

  return (
    <span
      data-slot="data-freshness"
      data-state={verdict.state}
      className={cn(
        'inline-flex items-center gap-1.5 text-xs leading-[18px] whitespace-nowrap tabular-nums',
        verdict.state === 'fresh' ? 'text-muted-foreground' : 'font-medium text-warning-text',
        className,
      )}
    >
      {verdict.state === 'fresh' ? null : <SeverityMark level="minor" label="" />}
      <span>
        数据 <time dateTime={verdict.state === 'missing' ? undefined : iso} className="font-mono">{clock}</time>
      </span>
      {verdict.state === 'stale' && verdict.ageMs !== null ? <span>· {formatFreshnessAge(verdict.ageMs)}</span> : null}
      {verdict.state === 'missing' ? <span>· 还没收到</span> : null}
    </span>
  );
}
