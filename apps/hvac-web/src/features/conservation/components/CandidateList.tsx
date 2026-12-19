import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Panel, PanelHeader } from '@/blocks/panel';
import type { BigNumber } from '@/components/hvac/page-skeleton';
import { planBigNumberSizes } from '@/components/hvac/page-skeleton-model';
import { SeverityMark } from '@/components/severity-mark';
import { StatusBadge, type StatusTone } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatTelemetryUnit } from '@/domain/centralPlantTelemetry';
import type { Command } from '@/features/control/command-api';
import { cn } from '@/lib/utils';
import { candidateStatusLabel, candidateSteps, type CandidateMeasureDraft, type CandidateState, type CandidateStatus } from '../conservation-model';
import { StepList } from './StepList';

/** One row of 候选建议: a supply temperature change or one stop, as the optimization service proposed it. */
export interface CandidateRow {
  readonly id: string;
  readonly source: 'supply' | 'staging';
  readonly title: string;
  readonly subtitle?: string;
  readonly kind: string;
  readonly estimate: string;
  readonly proposedAt: string;
  readonly origin: string;
  readonly proposer: string;
  readonly command: Command | undefined;
  readonly state: CandidateState;
  /** The measure the candidate becomes once its command succeeded. */
  readonly draft: CandidateMeasureDraft;
}

const TONE: Readonly<Record<CandidateStatus, StatusTone>> = {
  open: 'neutral',
  sending: 'in-progress',
  unknown: 'warning',
  failed: 'destructive',
  executed: 'in-progress',
  approved: 'warning',
  verifying: 'info',
  verified: 'success',
};

const statusBadge = (status: CandidateStatus, canManage: boolean) => (
  <StatusBadge tone={status === 'executed' && !canManage ? 'warning' : TONE[status]} label={candidateStatusLabel(status, canManage)} />
);

export function CandidateTable({ rows, selectedId, caption, canManage, onSelect, onAnalysis }: {
  readonly rows: readonly CandidateRow[];
  readonly selectedId: string | undefined;
  readonly caption: ReactNode;
  readonly canManage: boolean;
  readonly onSelect: (id: string) => void;
  readonly onAnalysis: () => void;
}) {
  return (
    <Panel aria-label="候选建议">
      <PanelHeader title="候选建议" caption={caption} action={<Button variant="link" size="sm" className="h-auto px-0" onClick={onAnalysis}>模型与负荷分析 ›</Button>} />
      {rows.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">现在没有需要调整的建议。</p>
      ) : (
        <Table aria-label="候选建议列表">
          <TableHeader>
            <TableRow>
              <TableHead>措施</TableHead>
              <TableHead>类型</TableHead>
              <TableHead className="text-right">预计可省</TableHead>
              <TableHead>状态</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id} data-state={row.id === selectedId ? 'selected' : undefined} className="cursor-pointer" onClick={() => onSelect(row.id)}>
                <TableCell className="max-w-0 min-w-56">
                  <button type="button" aria-pressed={row.id === selectedId} onClick={(event) => { event.stopPropagation(); onSelect(row.id); }} className="block max-w-full truncate text-left font-semibold outline-none focus-visible:underline">
                    {row.title}
                  </button>
                  {row.subtitle ? <span className="block truncate text-xs text-primary">{row.subtitle}</span> : null}
                  <span className="block truncate text-xs text-muted-foreground">{row.proposer}</span>
                </TableCell>
                <TableCell>{row.kind}</TableCell>
                <TableCell className="text-right tabular-nums">{row.estimate}</TableCell>
                <TableCell>{statusBadge(row.state.status, canManage)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Panel>
  );
}

/** The selected candidate: its four steps, the ways to its evidence and to the measure it is verified in. */
export function CandidateRail({ row, siteId, timeZone, canManage, problem, onOpenMeasure, onAnalysis }: {
  readonly row: CandidateRow;
  readonly siteId: string;
  readonly timeZone: string;
  readonly canManage: boolean;
  /** Why the page could not make the executed candidate a measure, when it could not. */
  readonly problem: string | undefined;
  readonly onOpenMeasure: (measureId: string) => void;
  readonly onAnalysis: () => void;
}) {
  return (
    <Panel aria-label="选中的候选">
      <PanelHeader title={<span className="block max-w-60 truncate" title={row.title}>{row.title}</span>} caption={row.subtitle} wrap={Boolean(row.subtitle)} />
      <StepList steps={candidateSteps({ proposedAt: row.proposedAt, source: row.origin, state: row.state, canManage })} timeZone={timeZone} />
      {problem ? (
        <p role="alert" className="border-t border-divider px-4 py-3 text-xs text-destructive-text">没能自动开始核实：{problem}</p>
      ) : null}
      <div className="flex flex-col items-start gap-2 border-t border-divider px-4 py-3 text-sm">
        <span className="text-xs font-medium text-muted-foreground">依据</span>
        {row.source === 'supply' ? (
          <Button variant="link" size="sm" className="h-auto px-0" onClick={onAnalysis}>计算依据（模型与负荷分析） ›</Button>
        ) : null}
        {row.command ? (
          <Link to="/operations/control" search={{ site: siteId, inspect: row.command.commandId }} className="font-medium text-primary hover:underline">已下发的指令（运行控制） ›</Link>
        ) : null}
        {row.state.measureId ? (
          <Button size="sm" variant="outline" onClick={() => onOpenMeasure(row.state.measureId!)}>{row.state.merged ? '查看正在核实的措施' : '查看措施'}<ChevronRight data-icon="inline-end" /></Button>
        ) : null}
      </div>
    </Panel>
  );
}

/** Four headline numbers rendered inside the 候选建议 tab below the stage tabs. */
export function CandidatesMetricsStrip({ metrics }: { readonly metrics: readonly BigNumber[] }) {
  const sizes = planBigNumberSizes(metrics);
  const lastRowStart = metrics.length - (metrics.length % 2 || 2);
  return (
    <Panel data-slot="page-metrics" className="grid grid-cols-2 divide-x divide-divider @xl/main:grid-flow-col @xl/main:auto-cols-fr @xl/main:grid-cols-none">
      {metrics.map((metric, index) => {
        const size = sizes[index] ?? 'md';
        const unit = formatTelemetryUnit(metric.unit);
        return (
          <div
            key={metric.key}
            data-size={size}
            className={cn(
              'flex min-w-0 flex-col gap-1 border-divider px-4 py-3 @max-xl/main:even:border-r-0',
              index < lastRowStart && '@max-xl/main:border-b',
            )}
          >
            <span className="truncate text-xs font-medium text-muted-foreground">{metric.label}</span>
            <span className={cn('inline-flex items-baseline gap-1.5 font-semibold tabular-nums', size === 'lg' ? 'text-metric-lg' : 'text-metric-md', metric.severity ? 'text-warning-text' : 'text-foreground')}>
              {metric.severity ? <SeverityMark level={metric.severity} className="self-center" /> : null}
              {metric.value ?? '—'}
              {metric.value !== null && unit ? <span className="text-xs font-medium tracking-normal text-subtle-foreground">{unit}</span> : null}
            </span>
            {metric.value === null && metric.missingReason ? (
              <span className="truncate text-xs text-muted-foreground">{metric.missingReason}</span>
            ) : metric.compare ? (
              <span className="min-w-0 text-xs text-muted-foreground">{metric.compare}</span>
            ) : null}
          </div>
        );
      })}
    </Panel>
  );
}

