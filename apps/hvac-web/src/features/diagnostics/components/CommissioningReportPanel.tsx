import { ClipboardCheck } from 'lucide-react';
import { Panel } from '@/blocks/panel';
import { SeverityMark } from '@/components/severity-mark';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { formatTime } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import {
  checkDisplayTitle,
  commissioningSummary,
  formatCommissioningWindowLabel,
  sortCommissioningChecks,
  statusMeta,
  toPlainOperatorText,
  type CommissioningInspection,
  type CommissioningStatus,
} from '../commissioning-model';

const BADGE_CLASS: Record<CommissioningStatus, string> = {
  FAIL: 'bg-destructive-soft text-destructive-text',
  WARN: 'bg-warning-soft text-warning-text',
  PASS: 'bg-success-soft text-success-text',
  INSUFFICIENT_ACTIVITY: 'bg-muted text-muted-foreground',
};

function StatusBadge({ status }: { readonly status: CommissioningStatus }) {
  const meta = statusMeta(status);
  return (
    <span className={cn('inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap', BADGE_CLASS[status])}>
      {status === 'FAIL' ? <SeverityMark level="critical" label="" /> : null}
      {status === 'WARN' ? <SeverityMark level="minor" label="" /> : null}
      {status === 'PASS' ? <span className="size-1.5 rounded-full bg-current" aria-hidden="true" /> : null}
      {meta.label}
    </span>
  );
}

export function CommissioningReportPanel({
  inspection,
  state,
  timeZone,
  running,
  canRun,
  onRun,
  onRetry,
}: {
  readonly inspection: CommissioningInspection | null;
  readonly state: 'pending' | 'error' | 'ready';
  readonly timeZone: string;
  readonly running: boolean;
  readonly canRun: boolean;
  readonly onRun: () => void;
  readonly onRetry: () => void;
}) {
  const summary = inspection ? commissioningSummary(inspection) : null;
  const orderedChecks = inspection ? sortCommissioningChecks(inspection.checks) : [];

  return (
    <Panel role="region" aria-label="调试体检" className="flex min-w-0 flex-col">
      <header className="flex min-h-12 flex-wrap items-center gap-2 border-b border-divider px-4 py-2.5">
        <ClipboardCheck className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-sm font-semibold">调试体检</h2>
        {inspection ? <StatusBadge status={inspection.overallStatus} /> : null}
        {inspection ? (
          <span className="text-xs text-muted-foreground tabular-nums">
            最近检查：{formatTime(inspection.createdAt, timeZone)} · {formatCommissioningWindowLabel(inspection.windowFrom, inspection.windowTo)}
          </span>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {state === 'error' ? (
            <Button type="button" size="sm" variant="outline" onClick={onRetry}>
              重试
            </Button>
          ) : null}
          <Button type="button" size="sm" variant="outline" disabled={!canRun || running} onClick={onRun}>
            {running ? <Spinner data-icon="inline-start" /> : null}
            {running ? '体检中' : '立即体检'}
          </Button>
        </div>
      </header>

      {state === 'pending' ? (
        <div className="grid grid-cols-1 gap-3 p-4 @3xl/main:grid-cols-2">
          <Skeleton className="h-24 rounded-lg" />
          <Skeleton className="h-24 rounded-lg" />
        </div>
      ) : state === 'error' ? (
        <div className="flex min-h-24 items-center justify-center p-6 text-sm text-muted-foreground">
          暂无法读取最近一次调试体检报告，请稍后重试或重新发起体检。
        </div>
      ) : !inspection || !summary ? (
        <div className="flex min-h-24 items-center justify-center p-6 text-sm text-muted-foreground">
          尚未执行调试体检，点击「立即体检」即可核查近 24 小时接线、探头方向、电表计数与无线传感状态。
        </div>
      ) : (
        <div className="flex flex-col gap-3 p-4">
          <p className="text-sm text-foreground">{summary.headline}</p>
          <div className="grid grid-cols-1 gap-3 @3xl/main:grid-cols-2">
            {orderedChecks.map((check) => (
              <section
                key={check.code}
                className={cn(
                  'flex min-w-0 flex-col gap-2 rounded-lg border p-3',
                  check.status === 'FAIL'
                    ? 'border-destructive/30 bg-destructive-soft/40'
                    : check.status === 'WARN'
                      ? 'border-warning/30 bg-warning-soft/40'
                      : 'border-divider bg-muted/40',
                )}
              >
                <div className="flex items-center gap-2">
                  <h3 className="truncate text-sm font-medium text-foreground">{checkDisplayTitle(check)}</h3>
                  <span className="ml-auto">
                    <StatusBadge status={check.status} />
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {toPlainOperatorText(check.summary)}
                </p>
                {check.findings.length > 0 ? (
                  <ul className="flex flex-col gap-2 border-t border-divider pt-2">
                    {check.findings.map((finding, idx) => (
                      <li key={`${check.code}-${idx}`} className="flex flex-col gap-1 text-xs">
                        <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                          <StatusBadge status={finding.severity} />
                          <span>{toPlainOperatorText(finding.subjectLabel)}</span>
                          {finding.peerLabel ? (
                            <span className="text-muted-foreground">↔ {toPlainOperatorText(finding.peerLabel)}</span>
                          ) : null}
                        </div>
                        <p className="leading-relaxed text-foreground">{toPlainOperatorText(finding.message)}</p>
                        {finding.locationHint ? (
                          <p className="text-muted-foreground">排查位置：{toPlainOperatorText(finding.locationHint)}</p>
                        ) : null}
                        <p className="text-muted-foreground">处理建议：{toPlainOperatorText(finding.action)}</p>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>
            ))}
          </div>
        </div>
      )}
    </Panel>
  );
}
