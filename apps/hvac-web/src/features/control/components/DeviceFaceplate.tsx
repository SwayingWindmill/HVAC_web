import { Check, Lock, LockOpen, Minus, Play, Plus, RotateCcw, Send, ShieldAlert, Square, TriangleAlert, X } from 'lucide-react';
import { useState } from 'react';
import { EquipmentTile } from '@/components/hvac/equipment-symbol';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Slider } from '@/components/ui/slider';
import { deviceStatus, ReadingValue } from '@/features/operations/realtime/device-presentation';
import type { PlantDevice } from '@/features/operations/realtime/plant-model';
import { plantEquipmentStatus } from '@/features/operations/realtime/process-flow-model';
import { formatCompactTime, formatDecimal } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import type { Command } from '../command-api';
import { ACTION_VERB, commandSummary, STATUS_PRESENTATION } from '../command-presentation';
import { buildActionConfirmation, evaluateDeviceGates, formatRange, type ControlGateCheck } from '../control-gates';
import { controlEquipmentKind, deviceInlineReadings, type ControlAction, type ControlSetting, type ControlTarget } from '../control-model';
import {
  controlActorLabel,
  DEVICE_PRIORITY_TIER_LABEL,
  formatLockRemaining,
  LOCK_PRESENTATION,
  type ActiveMaintenanceWindow,
  type AssetControlLockState,
  type DevicePriorityLockState,
  type SiteControlMode,
} from '../control-state';
import type { PendingCommand } from './CommandConfirmation';
import type { CommandActions } from './CommandLog';

const ACTION_BUTTON_LABEL: Readonly<Record<ControlAction['capability'], string>> = {
  START: '启动',
  STOP: '停止',
  START_UNIT_SEQUENCE: '一键启动',
  STOP_UNIT_SEQUENCE: '一键停机',
  RESET_FAULT: '复位',
};

const ASSET_ROLE_LABEL: Readonly<Record<string, string>> = {
  CHILLER: '冷机主机',
  CHILLED_WATER_PUMP: '冷冻水泵',
  COOLING_WATER_PUMP: '冷却水泵',
  COOLING_TOWER: '冷却塔',
  ISOLATION_VALVE: '电动隔断阀',
  MOTORIZED_VALVE: '电动调节阀',
};

function GateStatusMarker({ status }: { readonly status: ControlGateCheck['status'] }) {
  if (status === 'pass') {
    return (
      <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-success-soft text-success-text" aria-hidden="true">
        <Check className="size-2.5" />
      </span>
    );
  }
  if (status === 'warn') {
    return (
      <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-warning text-primary-foreground" aria-hidden="true">
        <TriangleAlert className="size-2.5" />
      </span>
    );
  }
  return (
    <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-destructive text-destructive-foreground" aria-hidden="true">
      <X className="size-2.5" />
    </span>
  );
}

function InlineSetpointEditor({
  target,
  setting,
  device,
  canSet,
  blockReason,
  timeZone,
  onCommand,
}: {
  readonly target: ControlTarget;
  readonly setting: ControlSetting;
  readonly device: PlantDevice | undefined;
  readonly canSet: boolean;
  readonly blockReason: string;
  readonly timeZone: string;
  readonly onCommand: (pending: PendingCommand) => void;
}) {
  const reading = setting.feedbackSourceKey && device ? device.reading(setting.feedbackSourceKey) : null;
  const [draft, setDraft] = useState('');
  const digits = setting.step < 1 ? 1 : 0;
  const parsed = draft === '' ? null : Number(draft);
  const steps = parsed === null ? 0 : (parsed - setting.minimum) / setting.step;
  const valid = parsed !== null
    && Number.isFinite(parsed)
    && parsed >= setting.minimum
    && parsed <= setting.maximum
    && Math.abs(steps - Math.round(steps)) < 1e-6;
  const currentNumeric = reading?.state === 'PRESENT' ? reading.numeric : null;
  const sliderValue = Math.min(setting.maximum, Math.max(setting.minimum, valid && parsed !== null ? parsed : (currentNumeric ?? setting.minimum)));

  const nudge = (direction: 1 | -1) => {
    const base = valid && parsed !== null ? parsed : (currentNumeric ?? setting.minimum);
    const rawSteps = (base - setting.minimum) / setting.step;
    const isOnGrid = Math.abs(rawSteps - Math.round(rawSteps)) < 1e-6;
    const nextStepIndex = isOnGrid
      ? Math.round(rawSteps) + direction
      : direction > 0
        ? Math.ceil(rawSteps)
        : Math.floor(rawSteps);
    const next = Math.min(setting.maximum, Math.max(setting.minimum, Number((setting.minimum + nextStepIndex * setting.step).toFixed(6))));
    setDraft(String(Number(next.toFixed(6))));
  };

  const submit = () => {
    if (!canSet || !valid || parsed === null) return;
    onCommand({
      target,
      title: `调整 ${target.assetName} 的${setting.label}？`,
      label: setting.label,
      pointId: setting.pointId,
      parameters: { [setting.parameterKey]: parsed },
      change: { from: reading, to: parsed, unit: setting.unit },
      facts: [
        { label: '可设范围', value: formatRange(setting) },
        { label: '读数时间', value: reading?.sampledAt ? formatCompactTime(reading.sampledAt, timeZone) : '—' },
      ],
    });
  };

  const delta = valid && parsed !== null && currentNumeric !== null ? parsed - currentNumeric : null;

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/45 p-3">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-foreground">{setting.label}</span>
        <span className="text-[11px] text-muted-foreground">可设 {formatRange(setting)}</span>
      </div>

      <Slider
        min={setting.minimum}
        max={setting.maximum}
        step={setting.step}
        value={[sliderValue]}
        disabled={!canSet}
        aria-label={`${setting.label}滑轨`}
        onValueChange={(values) => {
          const next = values[0];
          if (next !== undefined) setDraft(String(Number(next.toFixed(6))));
        }}
      />

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="减小"
            disabled={!canSet}
            onClick={() => nudge(-1)}
          >
            <Minus />
          </Button>
          <Input
            inputMode="decimal"
            aria-label={`${setting.label}目标值`}
            aria-invalid={draft !== '' && !valid}
            disabled={!canSet}
            placeholder={currentNumeric !== null ? formatDecimal(currentNumeric, digits) : '目标值'}
            value={draft}
            onChange={(event) => setDraft(event.target.value.trim())}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              submit();
            }}
            className="h-8 w-20 bg-card px-2 text-center font-mono text-[13px] tabular-nums"
          />
          {setting.unit ? <span className="text-xs text-muted-foreground">{setting.unit}</span> : null}
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="增大"
            disabled={!canSet}
            onClick={() => nudge(1)}
          >
            <Plus />
          </Button>
          {delta !== null && Math.abs(delta) > 1e-6 ? (
            <span className="rounded-sm bg-primary-soft px-1.5 font-mono text-[11px] font-medium text-primary">
              {delta > 0 ? '+' : '−'}{formatDecimal(Math.abs(delta), digits)}
            </span>
          ) : null}
        </div>

        <Button
          type="button"
          variant={canSet && valid ? 'default' : 'outline'}
          disabled={!canSet || !valid}
          title={!canSet ? blockReason : !valid ? '请输入有效设定值' : undefined}
          onClick={submit}
        >
          <Send data-icon="inline-start" />
          下发设定
        </Button>
      </div>

      {draft !== '' && !valid ? (
        <span className="text-xs text-destructive-text">超出可设范围或不是步进的整数倍</span>
      ) : null}
    </div>
  );
}

/**
 * The selected-device card in the right rail: readings, one line saying whether it can be
 * operated (the five checks fold underneath), the open command, the one primary action,
 * setpoints, then lock controls and the device's recent commands.
 */
export function DeviceFaceplate({
  target,
  unitName,
  device,
  mode,
  maintenance,
  locks,
  priorityLocks,
  commands,
  allTargets,
  runStateByDeviceCode,
  nameByDeviceCode,
  deviceIdByCode,
  labels,
  actions,
  myId,
  timeZone,
  nowMs,
  canManage,
  onSelectAsset,
  onCommand,
  onLock,
  onPriorityLock,
  onInspect,
  onOpenHistory,
}: {
  readonly target: ControlTarget;
  readonly unitName: string;
  readonly device: PlantDevice | undefined;
  readonly mode: SiteControlMode;
  readonly maintenance: ActiveMaintenanceWindow | null;
  readonly locks: ReadonlyMap<string, AssetControlLockState>;
  readonly priorityLocks: ReadonlyMap<string, DevicePriorityLockState>;
  readonly commands: readonly Command[];
  readonly allTargets: readonly ControlTarget[];
  readonly runStateByDeviceCode: ReadonlyMap<string, string>;
  readonly nameByDeviceCode: ReadonlyMap<string, string>;
  readonly deviceIdByCode: ReadonlyMap<string, string>;
  readonly labels: ReadonlyMap<string, { readonly assetName: string; readonly label: string; readonly unit: string | null }>;
  readonly actions: CommandActions;
  readonly myId: string;
  readonly timeZone: string;
  readonly nowMs: number;
  readonly canManage: boolean;
  readonly onSelectAsset: (assetId: string) => void;
  readonly onCommand: (pending: PendingCommand) => void;
  readonly onLock: (target: ControlTarget) => void;
  readonly onPriorityLock: (target: ControlTarget) => void;
  readonly onInspect: (commandId: string) => void;
  readonly onOpenHistory: () => void;
}) {
  const status = device ? deviceStatus(device) : null;
  const lock = locks.get(target.assetId);
  const priorityLock = priorityLocks.get(target.deviceId);
  const evalRes = evaluateDeviceGates({
    target,
    device,
    mode,
    maintenance,
    lock,
    priorityLock,
    commands,
    targets: allTargets,
    runStateByDeviceCode,
    nameByDeviceCode,
    deviceIdByCode,
    myId,
    timeZone,
    nowMs,
  });
  const inlineReadings = deviceInlineReadings(target, device, 4);
  const ownedPointIds = new Set([
    ...target.actions.map((item) => item.pointId),
    ...target.settings.map((setting) => setting.pointId),
  ]);
  const deviceCommands = commands
    .filter((command) => command.deviceId === target.deviceId || ownedPointIds.has(command.pointId))
    .slice(0, 2);
  const action = evalRes.primaryAction;
  const firstReading = inlineReadings[0]?.reading ?? null;
  const activeLock = lock && lock.lockMode !== 'UNLOCKED' ? lock : undefined;
  const activeLockLabel = lock && lock.lockMode !== 'UNLOCKED' ? LOCK_PRESENTATION[lock.lockMode].label : null;
  const blockingGate = evalRes.blockingGateIndex >= 0 ? evalRes.gates[evalRes.blockingGateIndex] : undefined;
  const summary: { readonly tone: 'muted' | 'warn' | 'fail'; readonly mark: string; readonly text: string } = !action
    ? { tone: 'muted', mark: '—', text: '这台设备没有可远程启停的控制点' }
    : evalRes.canAct
      ? { tone: 'muted', mark: '✓', text: `5 项条件都满足，可以${ACTION_VERB[action.capability]}` }
      : {
          tone: evalRes.blockingGateIndex <= 1 ? 'fail' : 'warn',
          mark: '▲',
          text: blockingGate && blockingGate.status !== 'pass' ? blockingGate.detail : evalRes.actionBlockReason,
        };
  const jump = blockingGate?.jumpTargetAssetId && blockingGate.jumpTargetName
    ? { assetId: blockingGate.jumpTargetAssetId, name: blockingGate.jumpTargetName }
    : null;
  const openCommand = evalRes.openCommand;

  return (
    <aside aria-label="设备精密操控台" className="flex min-w-0 flex-col rounded-[10px] border border-border bg-card shadow-xs">
      <div className="flex items-center gap-2.5 border-b border-divider px-4 pt-3.5 pb-2.5">
        <EquipmentTile kind={controlEquipmentKind(target.assetType)} status={plantEquipmentStatus(device, Boolean(activeLock), Boolean(openCommand))} />
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate text-sm leading-5 font-semibold">{target.assetName}</h2>
          <p className="truncate text-xs leading-[18px] text-muted-foreground">
            {[
              unitName && unitName !== target.assetName ? unitName : null,
              ASSET_ROLE_LABEL[target.assetType] ?? '受控设备',
              activeLockLabel ?? status?.label ?? '暂无实时数据',
            ].filter((part): part is string => Boolean(part)).join(' · ')}
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-3 px-4 py-3">
        {inlineReadings.length > 0 ? (
          <dl aria-label={`${target.assetName} 实时读数`} className="grid grid-cols-2 gap-x-4 gap-y-2">
            {inlineReadings.map(({ key, shortLabel, reading }) => (
              <div key={key} className="flex min-w-0 flex-col">
                <dt className="text-xs text-muted-foreground">{shortLabel}</dt>
                <dd className="font-mono text-base leading-[22px] font-semibold">
                  <ReadingValue reading={reading} />
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-xs text-muted-foreground">只有运行状态，没有单独的传感器读数</p>
        )}

        <div
          className={cn(
            'flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs leading-[18px]',
            summary.tone === 'fail'
              ? 'bg-destructive-soft text-destructive-text'
              : summary.tone === 'warn'
                ? 'bg-warning-soft text-warning-text'
                : 'bg-muted text-muted-foreground',
          )}
        >
          <span aria-hidden="true">{summary.mark}</span>
          <span className="min-w-0 flex-1">{summary.text}</span>
          {jump ? (
            <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => onSelectAsset(jump.assetId)}>
              选中 {jump.name} ›
            </Button>
          ) : null}
        </div>

        <details className="text-xs">
          <summary className="w-fit cursor-pointer rounded-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring-soft">
            查看 5 项条件（{evalRes.passedCount}/5 满足）
          </summary>
          <ol className="mt-2 divide-y divide-divider overflow-hidden rounded-lg border border-border">
            {evalRes.gates.map((gate) => (
              <li key={gate.index} className="grid grid-cols-[16px_84px_minmax(0,1fr)] items-center gap-2 px-2.5 py-1.5">
                <GateStatusMarker status={gate.status} />
                <span className="font-medium text-secondary-foreground">{gate.name}</span>
                <span className="truncate" title={gate.detail}>{gate.detail}</span>
              </li>
            ))}
          </ol>
        </details>

        {openCommand ? (
          <div
            className={cn(
              'flex flex-col gap-2 rounded-lg border p-2.5 text-xs',
              openCommand.status === 'DISPATCHING' ? 'border-primary-line bg-primary-soft' : 'border-warning/40 bg-warning-soft/55',
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-foreground">
                {commandSummary(openCommand, labels).title} · {STATUS_PRESENTATION[openCommand.status].label}
              </span>
              <button
                type="button"
                className="shrink-0 rounded-sm font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring-soft"
                onClick={() => onInspect(openCommand.commandId)}
              >
                经过 ›
              </button>
            </div>
            <div className="flex items-center gap-2">
              {openCommand.status === 'AWAITING_APPROVAL' ? (
                <>
                  <Button type="button" disabled={actions.busy || !actions.canApprove} onClick={() => actions.onApprove(openCommand)}>
                    批准
                  </Button>
                  <Button type="button" variant="outline" disabled={actions.busy} onClick={() => actions.onCancel(openCommand)}>
                    撤回
                  </Button>
                </>
              ) : openCommand.status === 'OUTCOME_UNKNOWN' ? (
                <>
                  <Button type="button" variant="outline" disabled={actions.busy} onClick={() => actions.onReconcile(openCommand.commandId, 'APPLIED')}>
                    已生效
                  </Button>
                  <Button type="button" variant="outline" disabled={actions.busy} onClick={() => actions.onReconcile(openCommand.commandId, 'NOT_APPLIED')}>
                    未生效
                  </Button>
                </>
              ) : (
                <span className="text-primary">正在执行，等设备反馈</span>
              )}
            </div>
          </div>
        ) : null}

        {action ? (
          <Button
            type="button"
            size="lg"
            variant={action.capability === 'STOP' ? 'outline' : 'default'}
            className={cn('w-full', action.capability === 'STOP' && 'border-destructive/40 text-destructive-text hover:bg-destructive-soft hover:text-destructive-text')}
            disabled={!evalRes.canAct}
            title={evalRes.actionBlockReason || undefined}
            onClick={() => {
              onCommand(
                buildActionConfirmation(
                  target,
                  action,
                  firstReading,
                  status?.label ?? '暂无实时数据',
                  `${ACTION_VERB[action.capability]} ${target.assetName}？`,
                ),
              );
            }}
          >
            {action.capability === 'START' ? <Play data-icon="inline-start" /> : action.capability === 'RESET_FAULT' ? <RotateCcw data-icon="inline-start" /> : <Square data-icon="inline-start" />}
            {ACTION_BUTTON_LABEL[action.capability]}
          </Button>
        ) : null}

        {target.settings.length > 0 ? (
          // Setpoints are a second-step task: folded so the right column keeps the page's height (DESIGN.md §5.2).
          <details key={target.assetId} className="text-xs">
            <summary className="w-fit cursor-pointer rounded-sm font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring-soft">
              调整设定值…
            </summary>
            <div className="mt-2 flex flex-col gap-3">
              {target.settings.map((setting) => (
                <InlineSetpointEditor
                  key={setting.pointId}
                  target={target}
                  setting={setting}
                  device={device}
                  canSet={evalRes.canSet}
                  blockReason={evalRes.settingBlockReason}
                  timeZone={timeZone}
                  onCommand={onCommand}
                />
              ))}
            </div>
          </details>
        ) : null}
      </div>

      <div className="mt-auto flex flex-col gap-2 border-t border-divider px-4 py-3 text-xs">
        <div className="flex items-center gap-2">
          {activeLock
            ? <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            : <LockOpen className="size-3.5 shrink-0 text-subtle-foreground" aria-hidden="true" />}
          <span className="min-w-0 flex-1 truncate" title={activeLock?.reason ?? undefined}>
            {activeLock
              ? `${activeLockLabel} · ${controlActorLabel(activeLock, myId)}${activeLock.reason ? ` · ${activeLock.reason}` : ''}`
              : '没有挂牌锁定'}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={activeLock ? `管理 ${target.assetName} 已锁定` : `管理 ${target.assetName} 锁定`}
            disabled={!canManage}
            title={canManage ? undefined : '当前账号没有锁定设备的权限'}
            onClick={() => onLock(target)}
          >
            {activeLock ? '修改或解除…' : '挂牌上锁…'}
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <ShieldAlert className={cn('size-3.5 shrink-0', priorityLock ? 'text-primary' : 'text-subtle-foreground')} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate" title={priorityLock?.reason}>
            {priorityLock
              ? `优先级锁：${DEVICE_PRIORITY_TIER_LABEL[priorityLock.lockedPriority]}及以上 · ${formatLockRemaining(priorityLock.lockedUntil, nowMs)}`
              : '没有优先级锁'}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!canManage}
            title={canManage ? undefined : '当前账号没有设置优先级锁定的权限'}
            onClick={() => onPriorityLock(target)}
          >
            {priorityLock ? '管理优先级锁…' : '设置优先级锁…'}
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-1.5 border-t border-divider px-4 py-3">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-foreground">这台设备最近的指令</span>
          <button
            type="button"
            className="rounded-sm font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring-soft"
            onClick={onOpenHistory}
          >
            全站记录 ›
          </button>
        </div>
        {deviceCommands.length > 0 ? (
          <div className="flex flex-col gap-1">
            {deviceCommands.map((command) => {
              const item = commandSummary(command, labels);
              return (
                <button
                  key={command.commandId}
                  type="button"
                  onClick={() => onInspect(command.commandId)}
                  className="flex h-8 items-center justify-between gap-2 rounded-md border border-border bg-muted/45 px-2.5 text-left text-xs outline-none hover:border-input-hover focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring-soft"
                >
                  <span className="truncate font-medium text-foreground">{item.title}</span>
                  <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                    {formatCompactTime(command.createdAt, timeZone, nowMs)} · {STATUS_PRESENTATION[command.status].label}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">这台设备最近没有指令</p>
        )}
      </div>
    </aside>
  );
}
