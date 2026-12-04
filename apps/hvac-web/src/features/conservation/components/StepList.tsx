import { formatTime } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import type { Step } from '../conservation-model';

const DOT: Readonly<Record<Step['state'], string>> = {
  done: 'border-primary bg-primary',
  current: 'border-primary bg-card',
  todo: 'border-dashed border-input bg-card',
};

const STATE_TEXT: Readonly<Record<Step['state'], string>> = { done: '已完成', current: '当前', todo: '未到' };

/** Where a measure has got to: 候选 → 批准 → 执行 → 核实, each with when it happened and what it is waiting on. */
export function StepList({ steps, timeZone }: { readonly steps: readonly Step[]; readonly timeZone: string }) {
  return (
    <ol aria-label="进度" className="flex flex-col px-4 py-4">
      {steps.map((step, index) => (
        <li key={step.key} className="relative grid grid-cols-[1.125rem_minmax(0,1fr)] gap-x-2.5 pb-4 last:pb-0">
          {index < steps.length - 1 ? (
            <span aria-hidden="true" className={cn('absolute top-5 bottom-0 left-2 w-0.5', step.state === 'done' ? 'bg-primary' : 'bg-divider')} />
          ) : null}
          <span aria-hidden="true" className={cn('mt-0.5 size-4.5 rounded-full border-2', DOT[step.state])} />
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className={cn('flex items-baseline gap-2 text-sm font-semibold', step.state === 'todo' && 'text-muted-foreground')}>
              {step.label}
              <span className="sr-only">（{STATE_TEXT[step.state]}）</span>
              {step.at ? <span className="font-mono text-xs font-normal text-muted-foreground">{formatTime(step.at, timeZone)}</span> : null}
            </span>
            <span className={cn('text-xs', step.warning ? 'text-warning-text' : 'text-muted-foreground')}>{step.note}</span>
          </div>
        </li>
      ))}
    </ol>
  );
}
