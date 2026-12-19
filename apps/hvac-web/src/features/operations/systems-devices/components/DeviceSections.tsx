import { useMemo, useState } from 'react';
import { Lock } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { CartesianGrid, ComposedChart, Line, XAxis, YAxis } from 'recharts';
import { listWorkOrders } from '@/api/work-orders';
import { HORIZONTAL_GRID, ChartContainer, ChartEmptySlotTooltip, ChartTooltip } from '@/components/ui/chart';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { formatTelemetryUnit } from '@/domain/centralPlantTelemetry';
import { CreateWorkOrderDialog } from '@/features/work-orders/CreateWorkOrderDialog';
import { OPEN_STATUSES, STATUS_LABELS } from '@/features/work-orders/work-order-presentation';
import { workOrderKeys } from '@/features/work-orders/work-order-queries';
import { activeLocks, controlActorLabel, LOCK_PRESENTATION, siteControlStateQuery } from '@/features/control/control-state';
import { formatCompactTime, getDateTimeFormatter } from '@/lib/operator-format';
import { KEY_READINGS, POWER_KEY } from '../../realtime/device-presentation';
import type { PlantDevice, PlantUnit } from '../../realtime/plant-model';
import { dayHistoryWindow, deviceDayHistoryQuery, MAX_HISTORY_KEYS } from '../device-history';
import { buildTimeSlots, fillGaugeSlots } from '../../trends/timeline';

// The pieces of one device's file that both the devices page and the realtime page's device sheet show.

const siteRoute = getRouteApi('/_app/_site');

export const CONNECTION_LABELS = { ONLINE: '在线', SLEEPING: '休眠中', OFFLINE: '离线', UNKNOWN: '未知' } as const;

/** What 分析原因 asks the assistant about a device: how it ran over the last day and whether its readings look wrong now. */
export const explainDeviceQuestion = (name: string) => `「${name}」最近 24 小时的运行情况如何？当前读数是否有异常？`;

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
export function ControlLockSummary({ assetId }: { readonly assetId: string }) {
  const { site, principal } = siteRoute.useRouteContext();
  const state = useQuery(siteControlStateQuery(site.id));
  const lock = activeLocks(state.data).get(assetId);
  if (!lock || lock.lockMode === 'UNLOCKED') return null;
  return (
    <div className="grid grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-0.5 rounded-lg bg-warning-soft px-3 py-2.5">
      <Lock className="size-[15px] text-warning-text" aria-hidden="true" />
      <span className="text-sm font-semibold">{LOCK_PRESENTATION[lock.lockMode].label} · 平台不下发指令</span>
      <Link to="/operations/control" search={{ site: site.id }} className="text-xs font-medium text-primary hover:underline">前往运行控制 ›</Link>
      <span className="col-span-2 col-start-2 text-xs text-secondary-foreground">
        {controlActorLabel(lock, principal.principalId)}{lock.updatedAt ? ` ${formatCompactTime(lock.updatedAt, site.timezone)}` : ''}{lock.reason ? ` · ${lock.reason}` : ''}
      </span>
    </div>
  );
}

/** Work orders raised against the device's Asset, newest first as the work center lists them. */
export function useDeviceWorkOrders(assetId: string | null) {
  const { site, principal } = siteRoute.useRouteContext();
  return useQuery({
    queryKey: workOrderKeys.source(site.id, 'ASSET', assetId ?? ''),
    queryFn: ({ signal }) => listWorkOrders({ sourceDomain: 'ASSET', sourceRef: assetId!, limit: 20 }, { siteId: site.id, signal }),
    enabled: Boolean(assetId) && principal.authorization.capabilities.includes('work-order.list'),
  });
}

export function isOpenWorkOrder(status: keyof typeof STATUS_LABELS): boolean {
  return OPEN_STATUSES.includes(status);
}

export function DeviceWorkOrderList({ assetId, limit }: { readonly assetId: string; readonly limit?: number }) {
  const { site } = siteRoute.useRouteContext();
  const workOrders = useDeviceWorkOrders(assetId);
  if (workOrders.isPending) return <Skeleton className="h-16" />;
  if (workOrders.isError) return <p className="text-sm text-destructive-text">工单暂时无法读取</p>;
  const items = workOrders.data.items;
  if (items.length === 0) return <p className="py-2 text-sm text-muted-foreground">暂无工单</p>;
  const shown = limit === undefined ? items : items.slice(0, limit);
  return (
    <ul className="divide-y divide-divider">
      {shown.map((workOrder) => (
        <li key={workOrder.workOrderId} className="flex items-center justify-between gap-3 py-2.5 text-sm">
          <Link
            to="/operations/work-center"
            search={{ site: site.id, view: 'all', inspect: workOrder.workOrderId }}
            className="min-w-0 truncate hover:underline"
          >
            {workOrder.title}
          </Link>
          <span className={isOpenWorkOrder(workOrder.status) ? 'shrink-0 text-xs font-medium text-primary' : 'shrink-0 text-xs text-muted-foreground'}>
            {STATUS_LABELS[workOrder.status]}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function CreateDeviceWorkOrderDialog({ device, assetId, open, onOpenChange }: {
  readonly device: PlantUnit;
  readonly assetId: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { site } = siteRoute.useRouteContext();
  const queryClient = useQueryClient();
  return (
    <CreateWorkOrderDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`为 ${device.name} 创建工单`}
      initial={{ title: `${device.name}：`, priority: 'MEDIUM', description: '' }}
      sourceReferences={[{ domain: 'ASSET', resourceId: assetId, relationship: 'ORIGIN' }]}
      onCreated={() => void queryClient.invalidateQueries({ queryKey: workOrderKeys.all(site.id) })}
    />
  );
}

/**
 * The last 24 hours of one reading: hourly average with its min–max band. Hours with no samples stay empty,
 * so an outage breaks the line instead of being bridged.
 */
export function DayTrend({ device, picker = 'select', height = 'h-52' }: {
  readonly device: PlantUnit;
  /** `chips` lays the readings out as a row of toggles (the page); `select` keeps them in a menu (the sheet). */
  readonly picker?: 'chips' | 'select';
  readonly height?: 'h-52' | 'h-60';
}) {
  const { site, principal } = siteRoute.useRouteContext();
  const targets = trendTargets(device);
  const [selectedId, setSelectedId] = useState(targets[0]?.id ?? '');
  const activeTarget = targets.find((target) => target.id === selectedId) ?? targets[0];
  const deviceKeys = activeTarget
    ? targets.filter((target) => target.deviceId === activeTarget.deviceId).map((target) => target.pointCode)
    : [];
  const window = useMemo(() => dayHistoryWindow(), [activeTarget?.deviceId ?? device.unitId]);
  const canRead = principal.authorization.capabilities.includes('telemetry.history.read');
  const history = useQuery({
    ...deviceDayHistoryQuery({
      siteId: site.id,
      deviceId: activeTarget?.deviceId ?? device.deviceId,
      keys: deviceKeys,
      timezone: site.timezone,
      csrfToken: principal.session.csrfToken,
      window,
    }),
    enabled: Boolean(activeTarget) && canRead,
  });
  if (!activeTarget) return <p className="py-10 text-center text-sm text-muted-foreground">该设备没有可画曲线的读数</p>;
  if (!canRead) return <p className="py-10 text-center text-sm text-muted-foreground">当前账号没有查看历史数据的权限</p>;

  const unit = activeTarget.unit;
  const hour = getDateTimeFormatter('zh-CN', { timeZone: site.timezone, hour: '2-digit', minute: '2-digit', hour12: false });
  const formatHour = (value: unknown) => {
    const ms = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
    return Number.isFinite(ms) ? hour.format(new Date(ms)) : '';
  };
  const recorded = history.data?.get(activeTarget.pointCode) ?? [];
  const slots = buildTimeSlots({ fromMs: window.fromMs, toMs: window.toMs, granularity: 'HOUR', timeZone: site.timezone });
  const data = fillGaugeSlots(slots, recorded).map((bucket) => ({
    at: bucket.startMs,
    average: bucket.average === null ? null : Number(bucket.average.toFixed(2)),
    min: bucket.minimum === null ? null : Number(bucket.minimum.toFixed(2)),
    max: bucket.maximum === null ? null : Number(bucket.maximum.toFixed(2)),
  }));
  const dataByAt = new Map(data.map((bucket) => [bucket.at, bucket]));

  const pickerControl = picker === 'chips' ? (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      value={activeTarget.id}
      onValueChange={(value) => { if (value) setSelectedId(value); }}
      aria-label="曲线读数"
      className="flex-wrap justify-start"
    >
      {targets.map((target) => (
        <ToggleGroupItem
          key={target.id}
          value={target.id}
          className="px-2.5 text-xs data-[state=on]:border-primary data-[state=on]:bg-primary-soft data-[state=on]:text-primary"
        >
          {target.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  ) : (
    <TrendSelect targets={targets} value={activeTarget.id} onChange={setSelectedId} />
  );

  return (
    <div className="flex flex-col gap-3">
      {targets.length > 1 ? pickerControl : null}
      {history.isPending ? (
        <Skeleton className={height} />
      ) : history.isError ? (
        <p className="py-10 text-center text-sm text-destructive-text">历史数据暂时无法读取</p>
      ) : recorded.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">最近 24 小时没有记录</p>
      ) : (
        <ChartContainer
          className={`aspect-auto ${height} w-full`}
          config={{
            average: { label: `平均${unit ? `（${unit}）` : ''}`, color: 'var(--chart-1)' },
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
                const slot = tooltipProps.label !== undefined ? dataByAt.get(Number(tooltipProps.label)) : undefined;
                if (tooltipProps.active && (!slot || slot.average === null) && tooltipProps.label !== undefined) {
                  return <ChartEmptySlotTooltip label={formatHour(tooltipProps.label)} />;
                }
                if (!tooltipProps.active || !slot || slot.average === null) return null;
                return (
                  <div className="grid min-w-36 items-start gap-1.5 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl">
                    <div className="font-medium">{formatHour(slot.at)}</div>
                    <div className="flex items-center justify-between gap-4">
                      <span className="flex items-center gap-1.5 text-muted-foreground">
                        <span className="size-2 shrink-0 rounded-xs bg-primary" />
                        平均
                      </span>
                      <span className="font-mono font-medium text-foreground tabular-nums">
                        {slot.average}{unit ? ` ${unit}` : ''}
                      </span>
                    </div>
                    {slot.min !== null && slot.max !== null ? (
                      <div className="flex items-center justify-between gap-4 text-muted-foreground">
                        <span>最小–最大</span>
                        <span className="font-mono tabular-nums">
                          {slot.min}–{slot.max}{unit ? ` ${unit}` : ''}
                        </span>
                      </div>
                    ) : null}
                  </div>
                );
              }}
            />
            <Line
              isAnimationActive={false}
              connectNulls={false}
              dataKey="average"
              stroke="var(--color-average)"
              strokeWidth={2}
              dot={{ r: 2, fill: 'var(--color-average)', strokeWidth: 0 }}
              activeDot={{ r: 4 }}
            />
          </ComposedChart>
        </ChartContainer>
      )}
    </div>
  );
}

function TrendSelect({ targets, value, onChange }: {
  readonly targets: readonly TrendTarget[];
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-8 w-44 self-end" aria-label="趋势读数"><SelectValue /></SelectTrigger>
      <SelectContent>
        {targets.map((target) => <SelectItem key={target.id} value={target.id}>{target.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
