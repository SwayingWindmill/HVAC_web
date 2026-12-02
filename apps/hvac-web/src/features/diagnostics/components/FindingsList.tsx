import { AlertCircle, CircleCheck } from 'lucide-react';
import { SeverityMark } from '@/components/severity-mark';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { formatDecimal, getDateTimeFormatter } from '@/lib/operator-format';
import { isOneOf } from '@/lib/typed';
import { cn } from '@/lib/utils';
import { ruleFor, severity, type Finding } from '../diagnostics-model';
import { groupByDay } from '../diagnostics-overview';
import { SEVERITY } from '../finding-presentation';

export type FindingsRange = '7d' | 'all';
const RANGES = ['7d', 'all'] as const satisfies readonly FindingsRange[];
const RANGE_LABELS: Readonly<Record<FindingsRange, string>> = { '7d': '近 7 天', all: '全部' };

const clock = (value: string, timeZone: string) =>
  getDateTimeFormatter('zh-CN', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value));

/** The left column of the findings panel: range chips, then findings by day, newest first. ↑/↓ walk the list. */
export function FindingsList({ range, counts, findings, olderCount, state, selectedId, timeZone, now, assetName, onRangeChange, onSelect, onRetry }: {
  readonly range: FindingsRange;
  readonly counts: Readonly<Record<FindingsRange, number>> | null;
  readonly findings: readonly Finding[];
  readonly olderCount: number;
  readonly state: 'pending' | 'error' | 'ready';
  readonly selectedId: string | undefined;
  readonly timeZone: string;
  readonly now: number;
  readonly assetName: (assetId: string) => string;
  readonly onRangeChange: (range: FindingsRange) => void;
  readonly onSelect: (id: string) => void;
  readonly onRetry: () => void;
}) {
  const groups = groupByDay(findings, timeZone, now);
  return (
    <div className="flex min-h-0 min-w-0 flex-col border-b border-divider @4xl/main:border-r @4xl/main:border-b-0">
      <div className="shrink-0 border-b border-divider px-3 py-2.5">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={1}
          value={range}
          onValueChange={(value) => { if (isOneOf(RANGES, value)) onRangeChange(value); }}
          aria-label="诊断结论范围"
        >
          {RANGES.map((key) => (
            <ToggleGroupItem key={key} value={key} className="gap-1.5 rounded-full px-3 data-[state=on]:border-primary data-[state=on]:bg-primary-soft data-[state=on]:text-primary">
              {RANGE_LABELS[key]}
              {counts ? <span className="font-mono text-micro text-muted-foreground tabular-nums">{counts[key]}</span> : null}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      {state === 'pending' ? (
        <div className="flex flex-col gap-2 p-4" aria-label="正在读取诊断结论"><Skeleton className="h-14" /><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
      ) : state === 'error' ? (
        <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
          <span className="flex size-9 items-center justify-center rounded-xl bg-destructive-soft text-destructive-text"><AlertCircle className="size-4.5" aria-hidden="true" /></span>
          <p className="text-sm font-semibold">诊断结论暂时读不到</p>
          <Button variant="outline" size="sm" onClick={onRetry}>重试</Button>
        </div>
      ) : findings.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
          <span className="flex size-9 items-center justify-center rounded-xl bg-success-soft text-success-text"><CircleCheck className="size-4.5" aria-hidden="true" /></span>
          <p className="text-sm font-semibold">{range === '7d' ? '近 7 天没有诊断结论' : '还没有诊断结论'}</p>
          <p className="text-xs text-muted-foreground">{range === '7d' && olderCount > 0 ? `更早的 ${olderCount} 条在「全部」里` : '诊断检出问题时会记在这里'}</p>
        </div>
      ) : (
        <ul
          aria-label="诊断结论列表"
          className="min-h-0 flex-1 overflow-y-auto"
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            const ids = findings.map((finding) => finding.id);
            const at = selectedId ? ids.indexOf(selectedId) : -1;
            const next = ids[Math.min(ids.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)))];
            if (!next) return;
            event.preventDefault();
            onSelect(next);
            event.currentTarget.querySelector<HTMLButtonElement>(`[data-finding="${next}"]`)?.focus();
          }}
        >
          {groups.map((group) => (
            <li key={group.key}>
              <h3 className="flex h-8 items-center gap-2 border-b border-divider bg-muted px-4 text-xs font-semibold text-muted-foreground">
                {group.label}
                <span className="font-mono font-medium text-subtle-foreground">{group.findings.length}</span>
              </h3>
              <ul>
                {group.findings.map((finding) => {
                  const selected = finding.id === selectedId;
                  const level = SEVERITY[severity(finding)];
                  return (
                    <li key={finding.id} className="border-b border-divider">
                      <button
                        type="button"
                        data-finding={finding.id}
                        aria-current={selected ? 'true' : undefined}
                        onClick={() => onSelect(finding.id)}
                        className={cn(
                          'relative grid w-full grid-cols-[10px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-4 py-2.5 text-left outline-none transition-colors duration-100 hover:bg-accent focus-visible:bg-accent focus-visible:ring-3 focus-visible:ring-ring-soft focus-visible:ring-inset active:bg-muted',
                          selected && 'bg-primary-soft before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary hover:bg-primary-soft',
                        )}
                      >
                        <SeverityMark level={level.level} label={level.label} />
                        <span className="truncate text-sm font-medium">{ruleFor(finding.findingType)?.title ?? '诊断结论'}</span>
                        <span className="font-mono text-xs text-subtle-foreground">{clock(finding.evaluationTo, timeZone)}</span>
                        <span className="col-start-2 col-end-4 truncate text-xs text-muted-foreground">
                          {assetName(finding.assetId)} · <span className="tabular-nums">{formatDecimal(finding.observedValue, 1)} {finding.valueUnit}</span> · {level.label}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
