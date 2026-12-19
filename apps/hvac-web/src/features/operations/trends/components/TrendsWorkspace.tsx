import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { AlertCircle, LineChart, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { PageMeta } from '@/blocks/page-header';
import { Panel, PanelLink } from '@/blocks/panel';
import { StateCard } from '@/blocks/state/state-card';
import { PageSkeleton } from '@/components/hvac/page-skeleton';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { AlarmRequestError } from '@/features/alarms/alarm-api';
import { PRIORITY_BY_SEVERITY } from '@/features/alarms/components/AlarmDetailPane';
import { CommandRequestError } from '@/features/control/command-api';
import { CreateWorkOrderDialog } from '@/features/work-orders/CreateWorkOrderDialog';
import { workOrderKeys } from '@/features/work-orders/work-order-queries';
import { useNow } from '@/hooks/use-now';
import { siteAssetModelQuery } from '@/api/site-asset-model';
import {
  TrendHistoryPermissionError,
  trendAggregateWindowQuery,
  trendCommandsQuery,
  trendOverlappingAlarmsQuery,
} from '../query';
import { buildTimeSlots } from '../timeline';
import {
  buildReadingsModel,
  buildTrendCatalog,
  deriveBuiltInPresets,
  findFirstBySourceKey,
  gaugeValues,
  indexBuckets,
  resolveTrendWindow,
  type TrendPointItem,
} from '../trends-model';
import { buildTrendOverlays, type TrendOverlayAlarmInput } from '../trends-overlays';
import { createTrendsHoverStore } from '../trends-hover-store';
import { resolveNavigatorSpan, selectionToWindow, shiftWindow } from '../trends-navigator';
import { GRANULARITY_LABELS, combineTrendsStatus, formatAt, readingsStatus, relatedTitle } from '../trends-presentation';
import { ReadingsPanel, type AlarmBand } from './ReadingsPanel';
import { TrendsEventRail } from './TrendsEventRail';
import { TrendsNavigator, type NavigatorMark } from './TrendsNavigator';
import { TrendsRangePicker } from './TrendsRangePicker';

const siteRoute = getRouteApi('/_app/_site');
const pageRoute = getRouteApi('/_app/_site/operations/trends');

const PLANT_POWER_KEY = 'hvac_meter.active_power';

export function TrendsWorkspace() {
  const { site, principal } = siteRoute.useRouteContext();
  const search = pageRoute.useSearch();
  const navigate = useNavigate({ from: '/operations/trends' });
  const queryClient = useQueryClient();
  const nowMs = useNow(60_000);
  const hoverStore = useMemo(() => createTrendsHoverStore(), []);
  const [workOrderAlarm, setWorkOrderAlarm] = useState<TrendOverlayAlarmInput | null>(null);

  const capabilities = principal.authorization.capabilities;
  const canListAlarms = capabilities.includes('alarm.list');
  const canReadCommands = capabilities.includes('site.read');
  const canCreateWorkOrder = capabilities.includes('work-order.create');

  const assetModel = useQuery(siteAssetModelQuery(site.id));
  const catalog = useMemo(() => (assetModel.data ? buildTrendCatalog(assetModel.data) : null), [assetModel.data]);

  const preset = useMemo(() => {
    if (!catalog || !search.preset || search.points) return null;
    return deriveBuiltInPresets(catalog).find((candidate) => candidate.id === search.preset) ?? null;
  }, [catalog, search.points, search.preset]);

  const relatedRefs = useMemo<readonly string[]>(() => {
    if (!catalog) return [];
    if (search.points) return search.points.split(',').map((ref) => ref.trim()).filter((ref) => catalog.byRef.has(ref));
    return preset?.pointRefs ?? [];
  }, [catalog, preset, search.points]);

  const windowState = useMemo(
    () =>
      resolveTrendWindow({
        window: search.window ?? '6h',
        from: search.from,
        to: search.to,
        granularity: search.granularity ?? 'auto',
        now: new Date(nowMs),
        timezone: site.timezone,
      }),
    [nowMs, search.from, search.granularity, search.to, search.window, site.timezone],
  );

  const allPoints = catalog?.points ?? [];
  const currentQuery = useQuery(
    trendAggregateWindowQuery({
      siteId: site.id,
      timezone: site.timezone,
      csrfToken: principal.session.csrfToken,
      points: allPoints,
      fromMs: windowState.fromMs,
      toMs: windowState.toMs,
      granularity: windowState.granularity,
      slotCount: windowState.slots.length,
      enabled: allPoints.length > 0,
    }),
  );

  const model = useMemo(
    () =>
      catalog && currentQuery.data
        ? buildReadingsModel({ catalog, window: windowState, bucketsByDevice: currentQuery.data, relatedRefs })
        : null,
    [catalog, currentQuery.data, relatedRefs, windowState],
  );

  const focusPoint: TrendPointItem | null =
    search.focus && catalog?.byRef.get(search.focus)?.kind === 'gauge' ? catalog.byRef.get(search.focus)! : null;
  const showCompare = search.compare === 'prev' && focusPoint !== null && !focusPoint.isSetpoint;
  const compareQuery = useQuery(
    trendAggregateWindowQuery({
      siteId: site.id,
      timezone: site.timezone,
      csrfToken: principal.session.csrfToken,
      points: focusPoint ? [focusPoint] : [],
      fromMs: windowState.compareFromMs,
      toMs: windowState.compareToMs,
      granularity: windowState.granularity,
      slotCount: windowState.compareSlots.length,
      enabled: showCompare,
    }),
  );
  const compareValues = useMemo(() => {
    if (!showCompare || !focusPoint || !compareQuery.data) return null;
    return gaugeValues(focusPoint, windowState.slots, indexBuckets(compareQuery.data, windowState.fromMs - windowState.compareFromMs));
  }, [compareQuery.data, focusPoint, showCompare, windowState]);

  // The strip above the readings: plant power over a wider stretch of time.
  const navigatorSpan = useMemo(() => resolveNavigatorSpan(windowState, nowMs), [nowMs, windowState]);
  const navigatorSlots = useMemo(
    () => buildTimeSlots({ fromMs: navigatorSpan.fromMs, toMs: navigatorSpan.toMs, granularity: navigatorSpan.granularity, timeZone: site.timezone }),
    [navigatorSpan, site.timezone],
  );
  const powerPoint = catalog ? (findFirstBySourceKey(catalog.points, PLANT_POWER_KEY) ?? null) : null;
  const powerQuery = useQuery(
    trendAggregateWindowQuery({
      siteId: site.id,
      timezone: site.timezone,
      csrfToken: principal.session.csrfToken,
      points: powerPoint ? [powerPoint] : [],
      fromMs: navigatorSpan.fromMs,
      toMs: navigatorSpan.toMs,
      granularity: navigatorSpan.granularity,
      slotCount: navigatorSlots.length,
      enabled: powerPoint !== null,
    }),
  );
  const powerValues = useMemo(
    () => (powerPoint && powerQuery.data ? gaugeValues(powerPoint, navigatorSlots, indexBuckets(powerQuery.data)) : null),
    [navigatorSlots, powerPoint, powerQuery.data],
  );

  // Alarms and commands are always on the time axis when the account may read them.
  const alarmsQuery = useQuery(
    trendOverlappingAlarmsQuery({ siteId: site.id, fromMs: navigatorSpan.fromMs, toMs: navigatorSpan.toMs, enabled: canListAlarms }),
  );
  const commandsQuery = useQuery(trendCommandsQuery({ siteId: site.id, enabled: canReadCommands }));
  const forbidden = (error: unknown) =>
    (error instanceof AlarmRequestError || error instanceof CommandRequestError) && (error.status === 401 || error.status === 403);
  const showAlarms = canListAlarms && !forbidden(alarmsQuery.error);
  const showCommands = canReadCommands && !forbidden(commandsQuery.error);

  const overlays = useMemo(
    () =>
      buildTrendOverlays({
        window: windowState,
        selectedPoints: focusPoint ? [focusPoint] : [],
        catalog,
        showAlarms,
        showCommands,
        alarms: alarmsQuery.data,
        commands: commandsQuery.data,
      }),
    [alarmsQuery.data, catalog, commandsQuery.data, focusPoint, showAlarms, showCommands, windowState],
  );
  const alarmBands = useMemo<readonly AlarmBand[]>(
    () => overlays.alarmSpans.map((span) => ({ id: span.id, fromMs: span.clampedStartMs })),
    [overlays.alarmSpans],
  );
  const navigatorMarks = useMemo<readonly NavigatorMark[]>(
    () =>
      showAlarms
        ? (alarmsQuery.data ?? []).map((alarm) => ({
            id: alarm.alarmId,
            atMs: Date.parse(alarm.firstOccurredAt),
            tone: alarm.currentSeverity === 'CRITICAL' ? ('fault' as const) : ('alarm' as const),
          }))
        : [],
    [alarmsQuery.data, showAlarms],
  );

  const setWindow = (next: { readonly fromMs: number; readonly toMs: number }) => {
    void navigate({
      search: (prev) => ({
        ...prev,
        window: 'custom',
        from: new Date(next.fromMs).toISOString(),
        to: new Date(next.toMs).toISOString(),
        granularity: undefined,
      }),
    });
  };

  const withDate = windowState.toMs - windowState.fromMs > 86_400_000 || windowState.preset === 'custom';
  const rangeText = `${formatAt(windowState.fromMs, site.timezone, withDate)} – ${formatAt(windowState.toMs, site.timezone, withDate)}`;
  const hasReadings = model?.groups.some((group) => group.rows.some((row) => row.validSlots > 0)) ?? false;
  const windowAlarms = useMemo(
    () => overlays.alarmSpans.map((span) => ({
      alarmId: span.alarm.alarmId,
      title: span.alarm.title,
      condition: span.alarm.condition,
      currentSeverity: span.alarm.currentSeverity,
      lastOccurredAt: span.alarm.lastOccurredAt,
    })),
    [overlays.alarmSpans],
  );
  const combinedStatus = model && !(showAlarms && alarmsQuery.isPending)
    ? combineTrendsStatus(hasReadings ? readingsStatus(model) : null, windowAlarms)
    : undefined;
  const status = combinedStatus
    ? {
        tone: combinedStatus.tone,
        text: combinedStatus.text,
        ...(combinedStatus.topAlarmId
          ? { action: <PanelLink to="/operations/alarms" search={{ site: site.id, inspect: combinedStatus.topAlarmId }}>前往告警</PanelLink> }
          : {}),
      }
    : undefined;

  const sourceBanner =
    search.source && search.sourceTitle ? (
      <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary-soft bg-primary-soft px-4 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-foreground">
            {search.source === 'alarm' ? `来自告警：${search.sourceTitle}` : `来自诊断：${search.sourceTitle}`}
          </span>
          {search.source === 'alarm' ? (
            <Link to="/operations/alarms" search={{ site: site.id, inspect: search.sourceId, view: 'all' }} className="font-medium text-primary hover:underline">
              返回告警 ›
            </Link>
          ) : (
            <Link to="/operations/diagnostics" search={{ site: site.id, inspect: search.sourceId, range: 'all' }} className="font-medium text-primary hover:underline">
              返回诊断 ›
            </Link>
          )}
        </div>
        <button
          type="button"
          aria-label="关闭来源提示"
          onClick={() => void navigate({ search: (prev) => ({ ...prev, source: undefined, sourceId: undefined, sourceTitle: undefined }) })}
          className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    ) : null;

  const body = (() => {
    if (assetModel.isPending) return <Skeleton className="h-96 rounded-xl" />;
    if (assetModel.isError || !catalog) {
      return (
        <Panel aria-label="读数目录读取失败">
          <StateCard icon={AlertCircle} tone="danger" title={<h2 className="text-sm font-semibold">站点的读数目录暂时无法读取</h2>} description="请检查网络后重试。">
            <Button variant="outline" size="sm" onClick={() => void assetModel.refetch()}>
              重试
            </Button>
          </StateCard>
        </Panel>
      );
    }
    if (catalog.points.length === 0) {
      return (
        <Panel aria-label="没有读数">
          <StateCard icon={LineChart} title={<h2 className="text-sm font-semibold">这个站点还没有接入读数</h2>} description="网关和设备读数接入后，这里会列出它们的历史变化。" />
        </Panel>
      );
    }
    if (currentQuery.error instanceof TrendHistoryPermissionError) {
      return (
        <Panel aria-label="没有权限">
          <StateCard icon={ShieldAlert} tone="warning" title={<h2 className="text-sm font-semibold">当前账号不能查看历史读数</h2>} description="如需查看，请联系管理员开通历史读数权限。" />
        </Panel>
      );
    }
    if (currentQuery.isError) {
      return (
        <Panel aria-label="读数读取失败">
          <StateCard icon={AlertCircle} tone="danger" title={<h2 className="text-sm font-semibold">历史读数暂时无法读取</h2>} description="请稍后重试，或换一个较短的时间范围。">
            <Button variant="outline" size="sm" onClick={() => void currentQuery.refetch()}>
              重试
            </Button>
          </StateCard>
        </Panel>
      );
    }
    if (!model) return <Skeleton className="h-96 rounded-xl" />;
    if (!hasReadings) {
      return (
        <Panel aria-label="这段时间没有读数">
          <StateCard icon={LineChart} title={<h2 className="text-sm font-semibold">这段时间没有收到任何读数</h2>} description="可以换到更长的时间范围，或到「网关与通讯」查看采集是否中断。" />
        </Panel>
      );
    }
    return (
      <ReadingsPanel
        model={model}
        fromMs={windowState.fromMs}
        toMs={windowState.toMs}
        timezone={site.timezone}
        relatedTitle={relatedTitle(search.source, preset?.title ?? null)}
        focusRef={focusPoint?.ref ?? null}
        order={search.order === 'device' ? 'device' : 'problems'}
        compare={{
          label: windowState.compareLabel,
          on: showCompare,
          values: compareValues,
          onToggle: (on) => void navigate({ search: (prev) => ({ ...prev, compare: on ? 'prev' : undefined }) }),
        }}
        eventLane={
          showAlarms || showCommands ? (
            <TrendsEventRail
              siteId={site.id}
              timezone={site.timezone}
              overlays={overlays}
              isPending={(showAlarms && alarmsQuery.isPending) || (showCommands && commandsQuery.isPending)}
              isError={(showAlarms && alarmsQuery.isError) || (showCommands && commandsQuery.isError)}
              onRetry={() => {
                if (alarmsQuery.isError) void alarmsQuery.refetch();
                if (commandsQuery.isError) void commandsQuery.refetch();
              }}
              canCreateWorkOrder={canCreateWorkOrder}
              onCreateWorkOrderForAlarm={setWorkOrderAlarm}
            />
          ) : (
            <span className="text-xs text-muted-foreground">当前账号不能查看告警和控制指令</span>
          )
        }
        alarmBands={alarmBands}
        hoverStore={hoverStore}
        onToggleFocus={(ref) =>
          void navigate({ search: (prev) => ({ ...prev, focus: prev.focus === ref ? undefined : ref }), replace: true, resetScroll: false })
        }
        onOrderChange={(order) =>
          void navigate({ search: (prev) => ({ ...prev, order: order === 'device' ? 'device' : undefined }), replace: true, resetScroll: false })
        }
      />
    );
  })();

  return (
    <>
      <PageSkeleton
        header={{
          title: '历史趋势',
          meta: (
            <PageMeta>
              {rangeText} · {GRANULARITY_LABELS[windowState.granularity]} · {model ? `${model.total} 个读数` : '读取中'}
            </PageMeta>
          ),
          actions: (
            <div className="flex flex-wrap items-center gap-2">
              <TrendsRangePicker
                windowState={windowState}
                timezone={site.timezone}
                nowMs={nowMs}
                onSelectWindow={(windowPreset) =>
                  void navigate({ search: (prev) => ({ ...prev, window: windowPreset, from: undefined, to: undefined, granularity: undefined }) })
                }
                onApplyCustomRange={(fromMs, toMs) => setWindow({ fromMs, toMs })}
                onSelectGranularity={(granularity) => void navigate({ search: (prev) => ({ ...prev, granularity }) })}
              />
              <Button variant="outline" size="sm" onClick={() => void queryClient.invalidateQueries({ queryKey: ['trends-aggregate', site.id] })}>
                <RefreshCw data-icon="inline-start" />
                刷新
              </Button>
            </div>
          ),
        }}
        status={status}
        main={
          <div className="flex flex-col gap-3">
            {sourceBanner}
            <TrendsNavigator
              span={navigatorSpan}
              power={powerValues}
              powerLabel={powerPoint?.seriesLabel ?? null}
              window={windowState}
              marks={navigatorMarks}
              timezone={site.timezone}
              canShiftLater={shiftWindow(windowState, 1, nowMs) !== null}
              onSelect={(start, end) => setWindow(selectionToWindow(navigatorSpan, start, end, nowMs))}
              onShift={(direction) => {
                const next = shiftWindow(windowState, direction, nowMs);
                if (next) setWindow(next);
              }}
            />
            {body}
          </div>
        }
      />
      {workOrderAlarm ? (
        <CreateWorkOrderDialog
          open
          onOpenChange={(open) => {
            if (!open) setWorkOrderAlarm(null);
          }}
          title="由告警创建工单"
          initial={{
            title: workOrderAlarm.title,
            priority: PRIORITY_BY_SEVERITY[workOrderAlarm.currentSeverity],
            description: [workOrderAlarm.summary, `趋势时段：${rangeText}`].filter(Boolean).join('\n'),
          }}
          sourceReferences={[{ domain: 'ALARM', resourceId: workOrderAlarm.alarmId, relationship: 'ORIGIN' }]}
          onCreated={() => void queryClient.invalidateQueries({ queryKey: workOrderKeys.all(site.id) })}
        />
      ) : null}
    </>
  );
}
