import { useState } from 'react';
import { Plus } from 'lucide-react';
import { getRouteApi, Link } from '@tanstack/react-router';
import { Panel, PanelCount, PanelHeader, PanelLink } from '@/blocks/panel';
import { BrandMark } from '@/components/brand-mark';
import { EQUIPMENT_STATE_LABELS } from '@/components/hvac/equipment-symbol-model';
import { RangeBar } from '@/components/hvac/range-bar';
import { Button } from '@/components/ui/button';
import { pointIsTrusted, type AssetsPointView } from '@/features/assets/operational-projection';
import { assetsDeviceTypeLabel } from '@/features/assets/model';
import { useAssistantPanel } from '@/features/assistant/assistant-panel-store';
import { formatTime } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { deviceStatus, KEY_READINGS, POWER_KEY, ReadingValue } from '../../realtime/device-presentation';
import { PLANT_CATEGORY_LABELS, tileReadings, unitPoints, type PlantReading, type PlantUnit } from '../../realtime/plant-model';
import { buildTrendPointRef } from '../../trends/trends-catalog';
import { MAX_TREND_POINTS } from '../../trends/trends-model';
import { boundAssetId, deviceLocation, deviceTagTokens, type DeviceIssue, type DirectoryEntry } from '../device-ledger';
import { DeviceMark } from './DeviceMark';
import {
  CONNECTION_LABELS,
  ControlLockSummary,
  CreateDeviceWorkOrderDialog,
  DayTrend,
  DeviceWorkOrderList,
  explainDeviceQuestion,
  isOpenWorkOrder,
  useDeviceWorkOrders,
} from './DeviceSections';

const siteRoute = getRouteApi('/_app/_site');

const STATE_TEXT = {
  running: 'text-success-text',
  stopped: 'text-muted-foreground',
  fault: 'font-semibold text-destructive-text',
  locked: 'font-semibold text-warning-text',
  unknown: 'text-muted-foreground',
} as const;

/** At most four readings: power and the category's key readings, else the device's own first numeric points. */
function headlineReadings(device: PlantUnit): PlantReading[] {
  const preferred = [POWER_KEY[device.category], ...KEY_READINGS[device.category]]
    .filter((key): key is string => Boolean(key))
    .map((key) => device.reading(key))
    .filter((reading): reading is PlantReading => Boolean(reading));
  if (preferred.length > 0) return preferred.slice(0, 4);
  const { lead, facts } = tileReadings(device, [], []);
  return lead ? [lead.reading, ...facts] : [];
}

const POINT_PROBLEM = { SUSPECT: '可疑', BAD: '无效', STALE: '过期' } as const;

/** Why a point's value should not be trusted, in two or three characters; null when it is fine. */
function pointProblem(point: AssetsPointView): string | null {
  if (point.state !== 'PRESENT') return '无数据';
  if (point.health && point.health.status !== 'HEALTHY') return POINT_PROBLEM[point.health.status];
  if (point.freshness !== 'FRESH') return '过期';
  if (point.quality !== 'GOOD') return '可疑';
  return null;
}

/** One device's file: what it is and how it is now, what is wrong and the way to fix it, its readings, last day, points, work and record. */
export function DeviceDossier({ entry }: { readonly entry: DirectoryEntry }) {
  const { unit: device } = entry;
  const { site, principal } = siteRoute.useRouteContext();
  const explain = useAssistantPanel((state) => state.explain);
  const [creatingWorkOrder, setCreatingWorkOrder] = useState(false);
  const capabilities = principal.authorization.capabilities;
  const assetId = boundAssetId(device);
  const canCreate = Boolean(assetId) && capabilities.includes('work-order.create');
  const canReadTrends = capabilities.includes('telemetry.history.read');
  const canControl = capabilities.includes('device.list');
  const canListAlarms = capabilities.includes('alarm.list');
  const trendPointRefs = device.members
    .flatMap((member) => member.row.telemetryPoints
      .filter((point) => point.status === 'ACTIVE' && (point.pointType === 'TELEMETRY' || point.pointType === 'STATE'))
      .map((point) => buildTrendPointRef(member.deviceId, point.pointCode)))
    .slice(0, MAX_TREND_POINTS)
    .join(',');
  const stateLabel = entry.kind ? EQUIPMENT_STATE_LABELS[entry.status.state] : deviceStatus(device).label;
  const stateTone = entry.kind ? STATE_TEXT[entry.status.state] : 'text-muted-foreground';

  return (
    <article aria-label={device.name} className="flex min-w-0 flex-col gap-4">
      <Panel>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
          <DeviceMark entry={entry} size="lg" />
          <div className="flex min-w-0 flex-1 basis-60 flex-col gap-1">
            <h2 className="truncate text-xl leading-7 font-semibold">{device.name}</h2>
            <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
              <span>{PLANT_CATEGORY_LABELS[device.category]}</span>
              <span aria-hidden="true">·</span>
              <span>{deviceLocation(device)}</span>
              <span aria-hidden="true">·</span>
              <span className={stateTone}>{stateLabel}</span>
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="outline" onClick={() => explain(explainDeviceQuestion(device.name))}>
              <BrandMark data-icon="inline-start" className="size-3.5 text-primary" />分析原因
            </Button>
            {canCreate ? (
              <Button onClick={() => setCreatingWorkOrder(true)}><Plus data-icon="inline-start" />创建工单</Button>
            ) : null}
          </div>
        </div>
        {canReadTrends || canControl || canListAlarms ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-divider px-5 py-2.5">
            {canReadTrends ? (
              <PanelLink to="/operations/trends" search={{ site: site.id, ...(trendPointRefs ? { points: trendPointRefs } : {}) }}>
                历史趋势
              </PanelLink>
            ) : null}
            {canControl ? (
              <PanelLink to="/operations/control" search={{ site: site.id }}>运行控制</PanelLink>
            ) : null}
            {canListAlarms ? (
              <PanelLink to="/operations/alarms" search={{ site: site.id, device: device.deviceId, view: 'all' }}>
                告警
              </PanelLink>
            ) : null}
          </div>
        ) : null}
        {entry.issues.length > 0 ? (
          <ul aria-label="需要处理" className="flex flex-col gap-2 border-t border-divider px-5 py-3">
            {entry.issues.map((issue) => (
              <li key={issue.kind}>
                {issue.kind === 'locked' && assetId ? <ControlLockSummary assetId={assetId} /> : <IssueRow device={device} issue={issue} />}
              </li>
            ))}
          </ul>
        ) : null}
      </Panel>

      <HeadlineReadings device={device} />

      <Panel aria-label="最近 24 小时">
        <PanelHeader title="最近 24 小时" caption="每小时平均值与范围" />
        <div className="px-4 pt-3 pb-4">
          <DayTrend key={device.unitId} device={device} picker="chips" height="h-60" />
        </div>
      </Panel>

      <div className="grid grid-cols-1 gap-4 @5xl/main:grid-cols-2">
        <PointsPanel device={device} />
        <div className="flex min-w-0 flex-col gap-4">
          {assetId && capabilities.includes('work-order.list') ? <WorkOrdersPanel assetId={assetId} /> : null}
          <RecordPanel device={device} />
        </div>
      </div>

      {canCreate && assetId ? (
        <CreateDeviceWorkOrderDialog device={device} assetId={assetId} open={creatingWorkOrder} onOpenChange={setCreatingWorkOrder} />
      ) : null}
      <p className="sr-only">数据时间 {formatTime(device.latestSampleAt ?? undefined, site.timezone)}</p>
    </article>
  );
}

/** One problem, said once, with the way onward beside it (DESIGN.md §5.1). */
function IssueRow({ device, issue }: { readonly device: PlantUnit; readonly issue: DeviceIssue }) {
  const { site, principal } = siteRoute.useRouteContext();
  const lastData = device.latestSampleAt ? `最近数据 ${formatTime(device.latestSampleAt, site.timezone)}` : '还没有收到数据';
  const fault = issue.kind === 'fault';
  const detail = {
    fault: '',
    offline: lastData,
    locked: '',
    'partial-offline': `${device.offlineMemberCount} / ${device.members.length} 台接入设备离线，读数可能不全`,
    stale: lastData,
  }[issue.kind];
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-3 py-2.5', fault ? 'bg-destructive-soft' : 'bg-warning-soft')}>
      <span className={cn('text-sm font-semibold', fault ? 'text-destructive-text' : 'text-warning-text')}>
        <span aria-hidden="true">{fault ? '◆ ' : '▲ '}</span>{issue.label}
      </span>
      {detail ? <span className="min-w-0 text-sm text-secondary-foreground">{detail}</span> : null}
      {fault && principal.authorization.capabilities.includes('alarm.list') ? (
        <Link
          to="/operations/alarms"
          search={{ site: site.id, device: device.deviceId, view: 'all' }}
          className="ml-auto text-xs font-medium text-primary hover:underline"
        >
          查看告警 ›
        </Link>
      ) : null}
    </div>
  );
}

function HeadlineReadings({ device }: { readonly device: PlantUnit }) {
  const readings = headlineReadings(device);
  if (readings.length === 0) return null;
  return (
    <section aria-label="主要读数" className="grid grid-cols-2 gap-3 @4xl/main:grid-cols-4">
      {readings.map((reading) => {
        const ranged = reading.normal !== null && reading.numeric !== null && reading.current;
        return (
          <div key={reading.label} className="flex min-w-0 flex-col gap-1.5 rounded-xl border bg-card px-4 py-3.5 shadow-xs">
            <span className="truncate text-xs text-muted-foreground">{reading.label}</span>
            <span className="truncate text-metric-lg font-semibold"><ReadingValue reading={reading} /></span>
            {ranged ? (
              <RangeBar value={reading.numeric} normal={reading.normal!} unit={reading.unit} label={reading.label} showValue={false} />
            ) : null}
          </div>
        );
      })}
    </section>
  );
}

const POINTS_COLLAPSED = 8;

/** Every point, the ones that cannot be trusted first; long lists fold after eight. */
function PointsPanel({ device }: { readonly device: PlantUnit }) {
  const [expanded, setExpanded] = useState(false);
  const points = unitPoints(device)
    .map((entry) => ({ ...entry, problem: pointProblem(entry.point) }))
    .sort((left, right) => Number(right.problem !== null) - Number(left.problem !== null));
  const healthy = points.filter((entry) => pointIsTrusted(entry.point)).length;
  const shown = expanded ? points : points.slice(0, POINTS_COLLAPSED);
  const merged = device.members.length > 1;
  return (
    <Panel aria-label="点位">
      <PanelHeader
        title="点位"
        caption={points.length === 0 ? undefined : `${healthy} / ${points.length} 正常`}
        badge={points.length - healthy > 0 ? <PanelCount count={points.length - healthy} tone="urgent" /> : undefined}
      />
      {points.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">该设备还没有登记点位</p>
      ) : (
        <>
          <dl className="divide-y divide-divider px-4">
            {shown.map(({ device: member, point, problem }) => {
              const telemetryPoint = member.row.telemetryPoints.find(
                (candidate) => candidate.id === point.pointId || candidate.pointCode === point.key,
              );
              const reading = telemetryPoint ? member.reading(telemetryPoint.sourceKey) : null;
              const ranged = reading && reading.normal && reading.state === 'PRESENT' && reading.numeric !== null
                ? { value: reading.numeric, normal: reading.normal, unit: reading.unit }
                : null;
              return (
                <div key={`${member.deviceId}:${point.key}`} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2 text-sm">
                  <dt className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{point.label}</span>
                    {merged ? <span className="truncate text-xs text-subtle-foreground">{member.row.device.displayName}</span> : null}
                  </dt>
                  {ranged ? (
                    <div className="w-40 shrink-0">
                      <RangeBar
                        value={ranged.value}
                        normal={ranged.normal}
                        unit={ranged.unit}
                        label={point.label}
                        showValue={false}
                      />
                    </div>
                  ) : null}
                  <dd className="flex shrink-0 items-baseline gap-2">
                    {problem ? <span className="text-xs font-medium text-warning-text">● {problem}</span> : null}
                    <span className={cn('font-medium tabular-nums', problem && 'text-muted-foreground')}>
                      {point.state === 'PRESENT' ? point.displayValue : '—'}
                      {point.state === 'PRESENT' && point.unit ? <span className="ml-1 text-xs font-normal text-subtle-foreground">{point.unit}</span> : null}
                    </span>
                  </dd>
                </div>
              );
            })}
          </dl>
          {points.length > POINTS_COLLAPSED ? (
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              aria-expanded={expanded}
              className="mx-4 my-2.5 self-start rounded-sm text-xs font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring-soft"
            >
              {expanded ? '收起' : `全部 ${points.length} 个点位 ›`}
            </button>
          ) : null}
        </>
      )}
    </Panel>
  );
}

function WorkOrdersPanel({ assetId }: { readonly assetId: string }) {
  const { site } = siteRoute.useRouteContext();
  const workOrders = useDeviceWorkOrders(assetId);
  const open = workOrders.data?.items.filter((item) => isOpenWorkOrder(item.status)).length ?? 0;
  return (
    <Panel aria-label="工单">
      <PanelHeader
        title="工单"
        caption={workOrders.data ? (open > 0 ? `${open} 张未完成` : '无未完成') : undefined}
        action={<PanelLink to="/operations/work-center" search={{ site: site.id }}>工单</PanelLink>}
      />
      <div className="px-4 pb-1">
        <DeviceWorkOrderList assetId={assetId} limit={5} />
      </div>
    </Panel>
  );
}

function RecordPanel({ device }: { readonly device: PlantUnit }) {
  const { site } = siteRoute.useRouteContext();
  const tags = deviceTagTokens(device);
  const communication = device.offlineMemberCount > 0 && device.connection !== 'OFFLINE'
    ? `部分离线（${device.offlineMemberCount} / ${device.members.length}）`
    : CONNECTION_LABELS[device.connection];
  return (
    <Panel aria-label="设备资料" className="flex-1">
      <PanelHeader title="设备资料" />
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 px-4 py-3 text-sm">
        <dt className="text-muted-foreground">通信</dt>
        <dd className={cn(device.connection === 'OFFLINE' && 'text-warning-text')}>{communication}</dd>
        <dt className="text-muted-foreground">最近数据</dt>
        <dd className={cn('tabular-nums', device.hasStaleData && 'text-warning-text')}>{formatTime(device.latestSampleAt ?? undefined, site.timezone)}</dd>
        <dt className="text-muted-foreground">登记时间</dt>
        <dd className="tabular-nums">{formatTime(device.row.device.createdAt, site.timezone)}</dd>
        {device.members.length > 1 ? (
          <>
            <dt className="text-muted-foreground">接入设备</dt>
            <dd>
              <ul aria-label="接入设备" className="flex flex-col gap-0.5">
                {device.members.map((member) => (
                  <li key={member.deviceId} className="flex min-w-0 gap-2">
                    <span className="truncate">{member.row.device.displayName}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{assetsDeviceTypeLabel(member.row.device.deviceType)} · {deviceStatus(member).label}</span>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        ) : null}
        {tags.length > 0 ? (
          <>
            <dt className="text-muted-foreground">标签</dt>
            <dd className="flex flex-wrap gap-1.5" aria-label="设备标签">
              {tags.map((token) => (
                <span key={token} className="rounded bg-secondary px-2 py-0.5 font-mono text-xs text-secondary-foreground">{token}</span>
              ))}
            </dd>
          </>
        ) : null}
      </dl>
    </Panel>
  );
}
