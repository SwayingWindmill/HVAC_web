import { Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { formatTime } from '@/lib/operator-format';
import { ACCOUNTING_RECALC_GRANULARITY_SHORT_LABEL, formatRecalcWindowLabel } from '../billing-model';
import type { AccountingRecalcJob } from '../query';

/** The latest recalculation job of cost and energy for the site: queued, running, failed or done. */
export function AccountingRecalcStatusStrip({ job, timeZone }: { readonly job: AccountingRecalcJob; readonly timeZone: string }) {
  const granularityText = ACCOUNTING_RECALC_GRANULARITY_SHORT_LABEL[job.granularity];
  const windowText = formatRecalcWindowLabel(job.windowStart, job.windowEnd, timeZone);
  const badge =
    job.status === 'PENDING' ? (
      <Badge variant="warning">■ 排队重算中</Badge>
    ) : job.status === 'RUNNING' ? (
      <Badge variant="default">
        <Loader2 className="motion-safe:animate-spin" aria-hidden="true" />● 正在重算
      </Badge>
    ) : job.status === 'FAILED' ? (
      <Badge variant="destructive">◆ 最近重算失败</Badge>
    ) : (
      <Badge variant="success">○ 最近重算完成</Badge>
    );
  const note =
    job.status === 'PENDING' ? (
      <span className="text-muted-foreground">
        等待后台执行{job.requestedByDisplay ? ` · 由 ${job.requestedByDisplay} 发起` : ''}
      </span>
    ) : job.status === 'RUNNING' ? (
      <span className="text-muted-foreground">正在重新计算分时电费与能耗，完成后将自动刷新</span>
    ) : job.status === 'FAILED' ? (
      <span className="text-destructive-text">{job.lastError.trim() || '请稍后重试或缩小重算日期范围'}</span>
    ) : (
      <span className="text-muted-foreground tabular-nums">完成于 {formatTime(job.finishedAt ?? job.updatedAt, timeZone)}</span>
    );
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="accounting-recalc-status-strip"
      className="flex flex-wrap items-center gap-2 text-xs"
    >
      {badge}
      <span className="font-medium text-foreground">
        {granularityText} · {windowText}
      </span>
      {note}
    </div>
  );
}
