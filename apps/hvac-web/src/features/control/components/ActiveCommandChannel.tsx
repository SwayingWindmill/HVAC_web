import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { formatCompactTime } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { SETTLED, WITHDRAWABLE, type Command } from '../command-api';
import { APPROVAL_LABEL, commandSummary, RISK_LABEL, STATUS_PRESENTATION } from '../command-presentation';
import type { CommandLabel } from '../control-model';
import type { CommandActions } from './CommandLog';

export interface FaultedDevice {
  readonly assetId: string;
  readonly assetName: string;
  readonly statusLabel: string;
  readonly unitName: string;
}

// Faults first, then what waits on a person to approve, then what waits on someone at the site.
function commandRank(command: Command): number {
  if (command.status === 'AWAITING_APPROVAL') return 0;
  if (command.status === 'OUTCOME_UNKNOWN') return 1;
  return 2;
}

const MARK = {
  fault: { glyph: '◆', className: 'text-destructive' },
  approval: { glyph: '▲', className: 'text-warning' },
  site: { glyph: '●', className: 'text-subtle-foreground' },
} as const;

function Item({ mark, title, time, meta, children }: {
  readonly mark: keyof typeof MARK;
  readonly title: string;
  readonly time?: string;
  readonly meta: string;
  readonly children: ReactNode;
}) {
  return (
    <li className="flex flex-col gap-1.5 border-b border-divider px-4 py-2.5 last:border-b-0">
      <div className="flex items-baseline gap-2">
        <span className={cn('w-2.5 shrink-0 text-xs', MARK[mark].className)} aria-hidden="true">{MARK[mark].glyph}</span>
        <span className="min-w-0 flex-1 truncate font-semibold" title={title}>{title}</span>
        {time ? <span className="shrink-0 font-mono text-[11px] text-subtle-foreground">{time}</span> : null}
      </div>
      <span className="pl-[18px] text-xs leading-[18px] text-muted-foreground">{meta}</span>
      <div className="flex flex-wrap items-center gap-2 pl-[18px]">{children}</div>
    </li>
  );
}

/**
 * The 需要处理 card at the top of the right rail: faulted equipment, then commands waiting for an
 * approval, then commands waiting for someone at the site to say whether they took effect.
 */
export function ActiveCommandChannel({
  commands,
  faults,
  labels,
  assetIdByDeviceId,
  timeZone,
  actions,
  onSelectAsset,
  onInspect,
}: {
  readonly commands: readonly Command[];
  readonly faults: readonly FaultedDevice[];
  readonly labels: ReadonlyMap<string, CommandLabel>;
  readonly assetIdByDeviceId: ReadonlyMap<string, string>;
  readonly timeZone: string;
  readonly actions: CommandActions;
  readonly onSelectAsset: (assetId: string) => void;
  readonly onInspect: (commandId: string) => void;
}) {
  const live = commands
    .filter((command) => !SETTLED.has(command.status))
    .sort((left, right) => commandRank(left) - commandRank(right));
  const count = faults.length + live.length;

  return (
    <section aria-label="需要处理" className="rounded-[10px] border border-border bg-card shadow-xs">
      <div className="flex h-11 items-center gap-2 border-b border-divider px-4">
        <h2 className="text-sm font-semibold">需要处理</h2>
        {count > 0 ? (
          <span className={cn(
            'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 font-mono text-[11px] font-semibold',
            faults.length > 0 ? 'bg-destructive-soft text-destructive-text' : 'bg-warning-soft text-warning-text',
          )}
          >
            {count}
          </span>
        ) : null}
      </div>

      {count === 0 ? (
        <p className="px-4 py-3 text-xs text-muted-foreground">没有故障，也没有等人处理的指令</p>
      ) : (
        <ul className="max-h-[320px] overflow-y-auto text-[13px]">
          {faults.map((fault) => (
            <Item key={fault.assetId} mark="fault" title={`${fault.assetName} ${fault.statusLabel}`} meta={`${fault.unitName} · 现场确认后在右侧复位`}>
              <Button type="button" variant="outline" onClick={() => onSelectAsset(fault.assetId)}>
                选中 {fault.assetName} ›
              </Button>
            </Item>
          ))}
          {live.map((command) => {
            const summary = commandSummary(command, labels);
            const targetAssetId = assetIdByDeviceId.get(command.deviceId);
            const isApproval = command.status === 'AWAITING_APPROVAL';
            const isUnknown = command.status === 'OUTCOME_UNKNOWN';
            const approvalText = isApproval && command.requiredApprovalCount > 0
              ? ` · ${APPROVAL_LABEL[command.approvalPolicy]} ${command.approvalCount}/${command.requiredApprovalCount}`
              : '';
            return (
              <Item
                key={command.commandId}
                mark={isApproval ? 'approval' : 'site'}
                title={`${summary.target} · ${summary.title}`}
                time={formatCompactTime(command.createdAt, timeZone)}
                meta={`${STATUS_PRESENTATION[command.status].label} · ${RISK_LABEL[command.risk]}${approvalText}`}
              >
                {isApproval ? (
                  <>
                    <Button
                      type="button"
                     
                      disabled={actions.busy || !actions.canApprove}
                      title={actions.canApprove ? undefined : '当前控制方式不允许批准下发'}
                      onClick={() => actions.onApprove(command)}
                    >
                      批准
                    </Button>
                    <Button type="button" variant="outline" disabled={actions.busy} onClick={() => actions.onCancel(command)}>
                      撤回
                    </Button>
                  </>
                ) : isUnknown ? (
                  <>
                    <Button type="button" variant="outline" disabled={actions.busy} onClick={() => actions.onReconcile(command.commandId, 'APPLIED')}>
                      已生效
                    </Button>
                    <Button type="button" variant="outline" disabled={actions.busy} onClick={() => actions.onReconcile(command.commandId, 'NOT_APPLIED')}>
                      没生效
                    </Button>
                  </>
                ) : WITHDRAWABLE.has(command.status) ? (
                  <Button type="button" variant="outline" disabled={actions.busy} onClick={() => actions.onCancel(command)}>
                    撤回
                  </Button>
                ) : null}
                <span className="flex-1" />
                {targetAssetId ? (
                  <button
                    type="button"
                    className="rounded-sm text-xs font-medium text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring-soft"
                    onClick={() => onSelectAsset(targetAssetId)}
                  >
                    选中设备
                  </button>
                ) : null}
                <button
                  type="button"
                  className="rounded-sm text-xs font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring-soft"
                  onClick={() => onInspect(command.commandId)}
                >
                  经过 ›
                </button>
              </Item>
            );
          })}
        </ul>
      )}
    </section>
  );
}
