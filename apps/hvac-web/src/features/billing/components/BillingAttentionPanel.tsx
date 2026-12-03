import { ChevronRight } from 'lucide-react';
import { Panel, PanelCount, PanelHeader } from '@/blocks/panel';
import { SeverityMark } from '@/components/severity-mark';
import { Skeleton } from '@/components/ui/skeleton';
import type { AttentionAction, AttentionItem } from '../billing-check-model';

// The right column: what the selected month's bill still needs, worst first, each with the one step that
// settles it. When nothing is left the column says so in one quiet line.

const ACTION_LABEL: Readonly<Record<Exclude<AttentionAction['kind'], 'inspect-bill'>, string>> = {
  'create-bill': '录入电费单',
  budget: '调整预算',
  anomalies: '查看剔除的读数',
  config: '前往计费设置',
};

export interface BillingAttentionPanelProps {
  readonly items: readonly AttentionItem[];
  readonly isPending: boolean;
  /** Whether an action can run for this account; actions it cannot run show as plain text. */
  readonly canRun: (action: AttentionAction) => boolean;
  readonly onAction: (action: AttentionAction) => void;
}

export function BillingAttentionPanel({ items, isPending, canRun, onAction }: BillingAttentionPanelProps) {
  const urgent = items.some((item) => item.severity !== 'info');
  return (
    <Panel aria-label="需要处理" className="flex flex-col">
      <PanelHeader title="需要处理" badge={items.length > 0 ? <PanelCount count={items.length} tone={urgent ? 'urgent' : 'neutral'} /> : undefined} />
      {isPending ? (
        <div className="flex flex-col gap-3 p-4" aria-hidden="true">
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className="flex flex-col gap-1.5">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-3.5 w-56" />
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">本月电费没有需要处理的事项</p>
      ) : (
        <ul className="flex flex-col divide-y divide-divider">
          {items.map((item) => {
            const label = item.action ? (item.action.kind === 'inspect-bill' ? item.action.label : ACTION_LABEL[item.action.kind]) : null;
            const runnable = item.action !== null && canRun(item.action);
            return (
              <li key={item.key} data-testid={`billing-attention-${item.key}`} className="flex flex-col gap-1 px-4 py-3">
                <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <SeverityMark level={item.severity} />
                  <span className="min-w-0">{item.title}</span>
                </span>
                <span className="pl-4.5 text-xs text-muted-foreground tabular-nums">{item.detail}</span>
                {item.action && label && runnable ? (
                  <button
                    type="button"
                    onClick={() => onAction(item.action!)}
                    className="ml-4.5 inline-flex w-fit items-center gap-0.5 rounded-sm text-xs font-medium text-primary transition-colors hover:text-primary-hover hover:underline focus-visible:ring-3 focus-visible:ring-ring-soft focus-visible:outline-none"
                  >
                    {label}
                    <ChevronRight className="size-3.5" aria-hidden="true" />
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
