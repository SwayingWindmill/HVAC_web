import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Panel, PanelHeader } from '@/blocks/panel';
import { StatusBadge, type StatusTone } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { Command } from '@/features/control/command-api';
import type { MeasurePrefill } from '@/features/savings/components/RegisterMeasureDialog';
import { candidateSteps, type CandidateStatus } from '../conservation-model';
import { StepList } from './StepList';

/** One row of 候选建议: a supply temperature change or one stop, as the optimization service proposed it. */
export interface CandidateRow {
  readonly id: string;
  readonly source: 'supply' | 'staging';
  readonly title: string;
  readonly kind: string;
  readonly estimate: string;
  readonly proposedAt: string;
  readonly origin: string;
  readonly proposer: string;
  readonly command: Command | undefined;
  readonly status: CandidateStatus;
  readonly measureId: string | null;
  readonly prefill: MeasurePrefill;
}

const STATUS: Readonly<Record<CandidateStatus, { readonly tone: StatusTone; readonly label: string }>> = {
  open: { tone: 'neutral', label: '待处理' },
  sent: { tone: 'warning', label: '已下发 · 待登记' },
  registered: { tone: 'success', label: '已登记为措施' },
};

/** Only a command that took effect can stand as a measure's evidence. */
export const executedId = (command: Command | undefined) => (command?.status === 'SUCCEEDED' ? command.commandId : null);

export function CandidateTable({ rows, selectedId, caption, onSelect, onAnalysis }: {
  readonly rows: readonly CandidateRow[];
  readonly selectedId: string | undefined;
  readonly caption: ReactNode;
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
                  <span className="block truncate text-xs text-muted-foreground">{row.proposer}</span>
                </TableCell>
                <TableCell>{row.kind}</TableCell>
                <TableCell className="text-right tabular-nums">{row.estimate}</TableCell>
                <TableCell><StatusBadge tone={STATUS[row.status].tone} label={STATUS[row.status].label} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Panel>
  );
}

/** The selected candidate: its four steps and the ways to its evidence and to the next step. */
export function CandidateRail({ row, siteId, timeZone, canManage, onRegister, onOpenMeasure, onAnalysis }: {
  readonly row: CandidateRow;
  readonly siteId: string;
  readonly timeZone: string;
  readonly canManage: boolean;
  readonly onRegister: () => void;
  readonly onOpenMeasure: (measureId: string) => void;
  readonly onAnalysis: () => void;
}) {
  return (
    <Panel aria-label="选中的候选">
      <PanelHeader title={<span className="block max-w-60 truncate" title={row.title}>{row.title}</span>} />
      <StepList steps={candidateSteps({ proposedAt: row.proposedAt, source: row.origin, status: row.status })} timeZone={timeZone} />
      <div className="flex flex-col items-start gap-2 border-t border-divider px-4 py-3 text-sm">
        <span className="text-xs font-medium text-muted-foreground">依据</span>
        {row.source === 'supply' ? (
          <Button variant="link" size="sm" className="h-auto px-0" onClick={onAnalysis}>计算依据（模型与负荷分析） ›</Button>
        ) : null}
        {row.command ? (
          <Link to="/operations/control" search={{ site: siteId, inspect: row.command.commandId }} className="font-medium text-primary hover:underline">已下发的指令（运行控制） ›</Link>
        ) : null}
        {row.measureId ? (
          <Button size="sm" variant="outline" onClick={() => onOpenMeasure(row.measureId!)}>查看登记的措施<ChevronRight data-icon="inline-end" /></Button>
        ) : canManage ? (
          <Button size="sm" variant="outline" onClick={onRegister}>登记为措施…</Button>
        ) : null}
      </div>
    </Panel>
  );
}

