import { useMemo, useState } from 'react';
import { Lock, Plus } from 'lucide-react';
import { BrandMark } from '@/components/brand-mark';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { Area, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from 'recharts';
import { listWorkOrders } from '@/api/work-orders';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { HORIZONTAL_GRID, ChartContainer, ChartEmptySlotTooltip, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { formatTelemetryUnit } from '@/domain/centralPlantTelemetry';
import { useAssistantPanel } from '@/features/assistant/assistant-panel-store';
import { CreateWorkOrderDialog } from '@/features/work-orders/CreateWorkOrderDialog';
import { STATUS_LABELS } from '@/features/work-orders/work-order-presentation';
import { workOrderKeys } from '@/features/work-orders/work-order-queries';
import { activeLocks, controlActorLabel, LOCK_PRESENTATION, siteControlStateQuery } from '@/features/control/control-state';
import { formatCompactTime, formatTime, getDateTimeFormatter } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { pointIsTrusted } from '@/features/assets/operational-projection';
import { assetsDeviceTypeLabel } from '@/features/assets/model';
import { deviceStatus, KEY_READINGS, POWER_KEY } from '../../realtime/device-presentation';
import { unitPoints, type PlantDevice, type PlantUnit } from '../../realtime/plant-model';
import { dayHistoryWindow, deviceDayHistoryQuery, MAX_HISTORY_KEYS } from '../device-history';
import { boundAssetId, deviceLocation, deviceTagTokens } from '../device-ledger';
import { buildTimeSlots, fillGaugeSlots } from '../../trends/timeline';

const siteRoute = getRouteApi('/_app/_site');

const CONNECTION_LABELS = { ONLINE: '在线', SLEEPING: '休眠中', OFFLINE: '离线', UNKNOWN: '未知' } as const;

/** What 解释 asks the assistant about a device: how it ran over the last day and whether its readings look wrong now. */
const explainDeviceQuestion = (name: string) => `「${name}」最近 24 小时的运行情况如何？当前读数是否有异常？`;

interface TrendTarget {
  readonly id: string;
  readonly deviceId: string;
  readonly pointCode: string;
  readonly label: string;
  readonly unit: string | null;
}

/** Numeric measurements worth a trend across all bound devices of a unit, key readings first. */
function trendTargets(device: PlantUnit): TrendTarget[] {
  const preferred = [POWER_KEY[device.category], ...KEY_READINGS[device.category]].filter((key): key is string => Boolean(key));
  const rank = (sourceKey: string) => {
    const index = preferred.indexOf(sourceKey);
    return index === -1 ? preferred.length : index;
  };
  const candidates: { readonly member: PlantDevice; readonly point: PlantDevice['row']['telemetryPoints'][number] }[] = [];
  for (const member of device.members) {
    for (const point of member.row.telemetryPoints) {
      if (point.status === 'ACTIVE' && point.pointType === 'TELEMETRY' && point.valueType === 'NUMBER') {
        candidates.push({ member, point });
      }
    }
  }
  return candidates
    .sort((left, right) => rank(left.point.sourceKey) - rank(right.point.sourceKey))
    .slice(0, MAX_HISTORY_KEYS)
    .map(({ member, point }) => ({
      id: `${member.deviceId}:${point.pointCode}`,
      deviceId: member.deviceId,
      pointCode: point.pointCode,
      label: member.row.operational.points.find((candidate) => candidate.key === point.pointCode)?.label ?? point.pointCode,
      unit: formatTelemetryUnit(point.unit),
    }));
}

/** The asset's control lock, owned by the control page: shown here only as a summary with the way there. */
function ControlLockSummary({ siteId, assetId, myId, timeZone }: { readonly siteId: string; readonly assetId: string; readonly myId: string; readonly timeZone: string }) {
  const state = useQuery(siteControlStateQuery(siteId));
  const lock = activeLocks(state.data).get(assetId);
  if (!lock || lock.lockMode === 'UNLOCKED') return null;
  return (
    <section aria-label="控制" className="flex flex-col gap-2.5">
      <h3 className="text-sm font-semibold">控制</h3>
      <div className="grid grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-0.5 rounded-lg bg-warning-soft px-3 py-2.5">
        <Lock className="size-[15px] text-warning-text" aria-hidden="true" />
        <span className="text-sm font-semibold">{LOCK_PRESENTATION[lock.lockMode].label} · 平台不下发指令</span>
        <Link to="/operations/control" search={{ site: siteId }} className="text-xs font-medium text-primary hover:underline">前往运行控制 ›</Link>
        <span className="col-span-2 col-start-2 text-xs text-secondary-foreground">
          {controlActorLabel(lock, myId)}{lock.updatedAt ? ` ${formatCompactTime(lock.updatedAt, timeZone)}` : ''}{lock.reason ? ` · ${lock.reason}` : ''}
        </span>
      </div>
    </section>
  );
}

export function DeviceInspector({ device, categoryLabel, onClose }: {
  readonly device: PlantUnit | undefined;
  readonly categoryLabel: string;
  readonly onClose: () => void;
}) {
  return (
    <Sheet modal={false} open={Boolean(device)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent showOverlay={false} className="overflow-y-auto">
        {device ? <DeviceDetail key={device.unitId} device={device} categoryLabel={categoryLabel} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function DeviceDetail({ device, categoryLabel }: { readonly device: PlantUnit; readonly categoryLabel: string }) {
  const { site, principal } = siteRoute.useRouteContext();
  const queryClient = useQueryClient();
  const explain = useAssistantPanel((state) => state.explain);
  const [creatingWorkOrder, setCreatingWorkOrder] = useState(false);
  const capabilities = principal.authorization.capabilities;
  const status = deviceStatus(device);
  const assetId = boundAssetId(device);
  const tags = deviceTagTokens(device);
  const points = unitPoints(device);

  const workOrders = useQuery({
    queryKey: workOrderKeys.source(site.id, 'ASSET', assetId ?? ''),
    queryFn: ({ signal }) => listWorkOrders({ sourceDomain: 'ASSET', sourceRef: assetId!, limit: 20 }, { siteId: site.id, signal }),
    enabled: Boolean(assetId) && capabilities.includes('work-order.list'),
  });

  return (
    <>
      <SheetHeader className="gap-1.5 border-b border-divider px-5 pt-4 pr-12 pb-3.5">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {categoryLabel} · {deviceLocation(device)}
          <StatusBadge tone={status.tone} label={status.label} />
        </div>
        <div className="flex items-start justify-between gap-3">
          <SheetTitle className="text-lg leading-[26px] font-semibold tracking-[-0.01em]">{device.name}</SheetTitle>
          <Button size="sm" variant="outline" className="shrink-0" onClick={() => explain(explainDeviceQuestion(device.name))}>
            <BrandMark data-icon="inline-start" className="size-3.5 text-primary" />分析原因
          </Button>
        </div>
        <SheetDescription className="sr-only">{categoryLabel}，{deviceLocation(device)}</SheetDescription>
      </SheetHeader>

      <div className="flex flex-col gap-5 px-5 py-4">
        <dl className="grid grid-cols-3 divide-x divide-divider rounded-lg border border-divider bg-muted py-2.5">
          {([
            ['通信', device.offlineMemberCount > 0 && device.connection !== 'OFFLINE' ? `部分离线（${device.offlineMemberCount}/${device.members.length}）` : CONNECTION_LABELS[device.connection]],
            ['最近数据', formatTime(device.latestSampleAt ?? undefined, site.timezone)],
            ['登记时间', formatTime(device.row.device.createdAt, site.timezone)],
          ] as const).map(([label, value]) => (
            <div key={label} className="flex flex-col gap-1 px-4">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="font-mono text-xs font-medium">{value}</dd>
            </div>
          ))}
        </dl>

        {tags.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5" aria-label="设备标签">
            <span className="text-xs text-muted-foreground">标签</span>
            {tags.map((token) => (
              <span
                key={token}
                className="rounded bg-secondary px-2 py-0.5 font-mono text-xs text-secondary-foreground"
              >
                {token}
              </span>
            ))}
          </div>
        ) : null}

        {assetId ? <ControlLockSummary siteId={site.id} assetId={assetId} myId={principal.principalId} timeZone={site.timezone} /> : null}

        {device.members.length > 1 ? (
          <section aria-label="接入设备" className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">接入设备<span className="ml-2 text-xs font-normal text-muted-foreground">{device.members.length} 台合并展示</span></h3>
            <ul className="divide-y divide-divider rounded-lg border border-divider bg-muted/40">
              {device.members.map((member) => {
                const memberStatus = deviceStatus(member);
                return (
                  <li key={member.deviceId} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">{member.row.device.displayName}</p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {assetsDeviceTypeLabel(member.row.device.deviceType)} · {member.row.operational.points.length} 个点位
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <StatusBadge tone={memberStatus.tone} label={memberStatus.label} />
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {formatCompactTime(member.latestSampleAt ?? undefined, site.timezone)}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        <section className="flex flex-col gap-2.5">
          <h3 className="text-sm font-semibold">当前读数<span className="ml-2 text-xs font-normal text-muted-foreground">{points.length} 个点位</span></h3>
          {points.length === 0 ? (
            <p className="text-sm text-muted-foreground">该设备还没有登记点位</p>
          ) : (
            <dl className="grid grid-cols-2 gap-2">
              {points.map(({ device: member, point }) => {
                const current = pointIsTrusted(point);
                const healthBadges = { SUSPECT: ['可疑', 'warning'], BAD: ['无效', 'destructive'], STALE: ['过期', 'neutral'] } as const;
                const health = point.health && point.health.status !== 'HEALTHY'
                  ? healthBadges[point.health.status]
                  : null;
                return (
                  <div key={`${member.deviceId}:${point.key}`} className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-divider bg-muted px-3 py-2">
                    <dt className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="truncate">{point.label}</span>
                      {health ? <StatusBadge tone={health[1]} label={health[0]} /> : null}
                    </dt>
                    <dd className={cn('text-base leading-[22px] font-semibold tracking-[-0.02em] tabular-nums', !current && 'text-muted-foreground')} title={current ? undefined : '数据过期或不可靠'}>
                      {point.state === 'PRESENT' ? point.displayValue : '—'}
                      {point.state === 'PRESENT' && point.unit ? <span className="ml-1 text-xs font-medium text-subtle-foreground">{point.unit}</span> : null}
                    </dd>
                    {device.members.length > 1 ? (
                      <p className="truncate text-[11px] text-subtle-foreground">{member.row.device.displayName}</p>
                    ) : null}
                    {point.measurement ? (
                      <p className="text-xs text-muted-foreground">
                        {point.measurement.lowConfidence ? '低置信 · ' : ''}不确定度 ±{(point.measurement.relative * 100).toFixed(point.measurement.relative >= 0.1 ? 0 : 1)}%
                      </p>
                    ) : null}
                    {point.probeOffsets.filter((suggestion) => suggestion.suggested && !suggestion.applied).map((suggestion) => (
                      <p key={suggestion.pairCode} className="text-xs text-muted-foreground">
                        零点建议{suggestion.offsetK >= 0 ? '减去' : '加上'} {Math.abs(suggestion.offsetK).toFixed(2)} K，未采用
                      </p>
                    ))}
                  </div>
                );
              })}
            </dl>
          )}
        </section>

        <DayTrend device={device} />

        {assetId ? (
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">设备工单</h3>
              {capabilities.includes('work-order.create') ? (
                <Button size="sm" variant="outline" onClick={() => setCreatingWorkOrder(true)}><Plus data-icon="inline-start" />创建工单</Button>
              ) : null}
            </div>
            {!workOrders.data ? null : workOrders.data.items.length === 0 ? (
              <p className="text-xs text-muted-foreground">暂无工单</p>
            ) : (
              <ul className="divide-y">
                {workOrders.data.items.map((workOrder) => (
                  <li key={workOrder.workOrderId} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <Link
                      to="/operations/work-center"
                      search={{ site: site.id, view: 'all', inspect: workOrder.workOrderId }}
                      className="truncate hover:underline"
                    >
                      {workOrder.title}
                    </Link>
                    <span className="shrink-0 text-xs text-muted-foreground">{STATUS_LABELS[workOrder.status]}</span>
                  </li>
                ))}
              </ul>
            )}
            <CreateWorkOrderDialog
              open={creatingWorkOrder}
              onOpenChange={setCreatingWorkOrder}
              title={`为 ${device.name} 创建工单`}
              initial={{ title: `${device.name}：`, priority: 'MEDIUM', description: '' }}
              sourceReferences={[{ domain: 'ASSET', resourceId: assetId, relationship: 'ORIGIN' }]}
              onCreated={() => void queryClient.invalidateQueries({ queryKey: workOrderKeys.all(site.id) })}
            />
          </section>
        ) : null}
      </div>
    </>
  );
}

function DayTrend({ device }: { readonly device: PlantUnit }) {
  const { site, principal } = siteRoute.useRouteContext();
  const targets = trendTargets(device);
  const [selectedId, setSelectedId] = useState(targets[0]?.id ?? '');
  const activeTarget = targets.find((target) => target.id === selectedId) ?? targets[0];
  const deviceKeys = activeTarget
    ? targets.filter((target) => target.deviceId === activeTarget.deviceId).map((target) => target.pointCode)
    : [];
  const window = useMemo(() => dayHistoryWindow(), [activeTarget?.deviceId ?? device.unitId]);
  const history = useQuery({
    ...deviceDayHistoryQuery({
      siteId: site.id,
      deviceId: activeTarget?.deviceId ?? device.deviceId,
      keys: deviceKeys,
      timezone: site.timezone,
      csrfToken: principal.session.csrfToken,
      window,
    }),
    enabled: Boolean(activeTarget) && principal.authorization.capabilities.includes('telemetry.history.read'),
  });
  if (!activeTarget) return null;

  const unit = activeTarget.unit;
  const hour = getDateTimeFormatter('zh-CN', { timeZone: site.timezone, hour: '2-digit', minute: '2-digit', hour12: false });
  const formatHour = (value: unknown) => {
    const ms = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
    return Number.isFinite(ms) ? hour.format(new Date(ms)) : '';
  };
  const recorded = history.data?.get(activeTarget.pointCode) ?? [];
  const slots = buildTimeSlots({
    fromMs: window.fromMs,
    toMs: window.toMs,
    granularity: 'HOUR',
    timeZone: site.timezone,
  });
  const data = fillGaugeSlots(slots, recorded).map((bucket) => ({
    at: bucket.startMs,
    average: bucket.average === null ? null : Number(bucket.average.toFixed(2)),
    range: bucket.minimum !== null && bucket.maximum !== null
      ? [Number(bucket.minimum.toFixed(2)), Number(bucket.maximum.toFixed(2))]
      : null,
  }));

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">最近 24 小时<span className="ml-2 text-xs font-normal text-muted-foreground">每小时平均值与范围</span></h3>
        <Select value={activeTarget.id} onValueChange={setSelectedId}>
          <SelectTrigger className="h-8 w-44" aria-label="趋势读数"><SelectValue /></SelectTrigger>
          <SelectContent>
            {targets.map((target) => <SelectItem key={target.id} value={target.id}>{target.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {history.isPending ? (
        <Skeleton className="h-52" />
      ) : history.isError ? (
        <p className="text-sm text-destructive">历史数据暂不可读：{history.error.message}</p>
      ) : recorded.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">最近 24 小时没有记录</p>
      ) : (
        <ChartContainer
          className="aspect-auto h-52 w-full"
          config={{
            average: { label: `平均${unit ? `（${unit}）` : ''}`, color: 'var(--chart-1)' },
            range: { label: '最小–最大', color: 'var(--chart-1)' },
          }}
        >
          <ComposedChart accessibilityLayer data={data} margin={{ left: 4, right: 8 }}>
            <CartesianGrid {...HORIZONTAL_GRID} />
            <XAxis
              dataKey="at"
              type="number"
              scale="time"
              domain={[window.fromMs, window.toMs]}
              tickFormatter={(at: number) => hour.format(new Date(at))}
              axisLine={false}
              tickLine={false}
              minTickGap={24}
            />
            <YAxis axisLine={false} tickLine={false} width={44} domain={['auto', 'auto']} />
            <ChartTooltip
              cursor={{ strokeDasharray: '3 3' }}
              content={(tooltipProps) => {
                const hasValue = tooltipProps.payload?.some(
                  (entry) => entry.value !== null && entry.value !== undefined,
                );
              if (tooltipProps.active && !hasValue && tooltipProps.label !== undefined) {
                return <ChartEmptySlotTooltip label={formatHour(tooltipProps.label)} />;
              }
                return (
                  <ChartTooltipContent
                    active={tooltipProps.active}
                    payload={tooltipProps.payload}
                    label={tooltipProps.label}
                    labelFormatter={formatHour}
                  />
                );
              }}
            />
            <Area isAnimationActive={false} connectNulls={false} dataKey="range" stroke="none" fill="var(--color-range)" fillOpacity={0.15} />
            <Line isAnimationActive={false} connectNulls={false} dataKey="average" stroke="var(--color-average)" strokeWidth={2} dot={false} />
          </ComposedChart>
        </ChartContainer>
      )}
    </section>
  );
}
