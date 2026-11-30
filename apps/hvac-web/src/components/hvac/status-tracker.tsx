import type { CSSProperties } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import {
  TRACKER_STATUS_LABELS,
  formatTrackerSlot,
  summarizeTracker,
  trackerSummaryText,
  type TrackerCell,
  type TrackerStatus,
  type TrackerSubject,
} from './status-tracker-model';

export interface StatusTrackerProps {
  readonly cells: readonly TrackerCell[];
  /** gateway: online / offline words, warm red for offline; data: complete / gap words, amber for gaps. */
  readonly subject: TrackerSubject;
  readonly timeZone: string;
  /** Accessible name of the strip, e.g. "1# 网关 今日在线". */
  readonly label: string;
  /** Axis text under the first and last cell, e.g. "00:00" / "现在". */
  readonly startLabel?: string;
  readonly endLabel?: string;
  readonly className?: string;
}

// Shape carries the state as well as colour: ok is a solid neutral bar, partial fills the lower half,
// down is the hatched "missing data" placeholder of DESIGN.md §4.1 Chart, pending is a dashed outline.
function cellStyle(status: TrackerStatus, subject: TrackerSubject): { readonly className: string; readonly style?: CSSProperties } {
  const warm = subject === 'gateway' ? 'var(--destructive)' : 'var(--warning)';
  const soft = subject === 'gateway' ? 'var(--destructive-soft)' : 'var(--warning-soft)';
  if (status === 'ok') return { className: 'bg-chart-inactive' };
  if (status === 'pending') return { className: 'border border-dashed border-input' };
  if (status === 'partial') return { className: '', style: { background: `linear-gradient(to top, ${warm} 0 50%, var(--secondary) 50% 100%)` } };
  return { className: '', style: { background: `repeating-linear-gradient(135deg, ${warm} 0 2px, ${soft} 2px 4px)` } };
}

/** One cell per time slot; quiet grey while covered, warm and hatched where the gateway or data was missing. */
export function StatusTracker({ cells, subject, timeZone, label, startLabel, endLabel, className }: StatusTrackerProps) {
  const summary = summarizeTracker(cells);
  const words = TRACKER_STATUS_LABELS[subject];
  const spoken = `${label}：${trackerSummaryText(subject, summary)}`;

  return (
    <div data-slot="status-tracker" className={cn('flex min-w-0 flex-col gap-1', className)}>
      <ol aria-label={spoken} className="flex h-6 items-stretch gap-0.5">
        {cells.map((cell) => {
          const look = cellStyle(cell.status, subject);
          const text = `${formatTrackerSlot(cell.start, cell.end, timeZone)} ${words[cell.status]}${cell.status === 'partial' && cell.coverage !== null ? `（${Math.round(cell.coverage * 100)}%）` : ''}`;
          return (
            <Tooltip key={cell.start}>
              <TooltipTrigger asChild>
                <li aria-label={text} data-status={cell.status} className={cn('min-w-0.5 flex-1 rounded-[2px]', look.className)} style={look.style} />
              </TooltipTrigger>
              <TooltipContent className="tabular-nums">{text}</TooltipContent>
            </Tooltip>
          );
        })}
      </ol>
      {startLabel || endLabel ? (
        <div className="flex justify-between font-mono text-[11px] leading-4 text-subtle-foreground tabular-nums" aria-hidden="true">
          <span>{startLabel}</span>
          <span>{endLabel}</span>
        </div>
      ) : null}
    </div>
  );
}
