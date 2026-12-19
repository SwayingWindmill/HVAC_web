import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { CalendarClock, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import type { OperatingExceptionStatus } from '@/api/generated/platformGateway.gen';
import { siteAssetModelQuery } from '@/api/site-asset-model';
import { siteTariffQuery } from '@/api/site-tariff';
import { Panel } from '@/blocks/panel';
import { StateCard } from '@/blocks/state/state-card';
import { PageSkeleton } from '@/components/hvac/page-skeleton';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { CreateWorkOrderDialog } from '@/features/work-orders/CreateWorkOrderDialog';
import { workOrderKeys } from '@/features/work-orders/work-order-queries';
import { useNow } from '@/hooks/use-now';
import { wallTime } from '@/lib/site-time';
import { notifySuccess } from '@/lib/toast';
import {
  deviationWorkOrdersQuery,
  scheduleErrorMessage,
  schedulePlantAggregateQuery,
  siteOperatingExceptionsListQuery,
  siteOperatingExceptionsWindowQuery,
  siteOperatingScheduleQuery,
} from '../query';
import {
  addCalendarDays,
  buildActualRunSegments,
  buildDeviationWorkOrderDraft,
  classifyRunningBuckets,
  detectUnscheduledRunningDeviations,
  extractSchedulePlantMonitorTargets,
  pendingChangesByDate,
  resolveEffectiveRange,
  siteLocalDateString,
  type ScheduleDeviation,
} from '../schedule-model';
import { buildScheduleSummary } from '../schedule-summary';
import { ExceptionDecisionDialog, type ExceptionDecisionRequest } from './ExceptionDecisionDialog';
import { ExceptionRequestDialog, type ExceptionRequestInitial } from './ExceptionRequestDialog';
import { ExceptionsSummaryCard, WeeklyRuleCard } from './ScheduleAside';
import { ScheduleEditorDialog } from './ScheduleEditorDialog';
import { ScheduleExceptionsTab } from './ScheduleExceptionsTab';
import { resolveScheduleInspection, ScheduleInspectorDrawer } from './ScheduleInspectorDrawer';
import { ScheduleRangeTimeline } from './ScheduleRangeTimeline';

const siteRoute = getRouteApi('/_app/_site');
const pageRoute = getRouteApi('/_app/_site/operations/schedules');

/** Days shown before the anchor date (today by default) and after it: the past week to check, the next week to plan. */
const DAYS_BEFORE = 6;
const DAY_COUNT = 14;

export function SchedulesWorkspace() {
  const { site, principal } = siteRoute.useRouteContext();
  const search = pageRoute.useSearch();
  const navigate = useNavigate({ from: '/operations/schedules' });
  const queryClient = useQueryClient();
  const nowMs = useNow(60_000);

  const capabilities = principal.authorization.capabilities;
  const canManageSchedule = capabilities.includes('schedule.manage');
  const canRequestException = canManageSchedule || capabilities.includes('schedule.request');
  const canReadTelemetryHistory = capabilities.includes('telemetry.history.read');
  const canListWorkOrders = capabilities.includes('work-order.list');
  const canCreateWorkOrder = capabilities.includes('work-order.create');

  const todayDate = useMemo(() => siteLocalDateString(new Date(nowMs), site.timezone), [nowMs, site.timezone]);
  const anchorDate = search.date ?? todayDate;
  const startDate = addCalendarDays(anchorDate, -DAYS_BEFORE);
  const endDate = addCalendarDays(startDate, DAY_COUNT - 1);
  const nowMinute = useMemo(() => {
    const local = wallTime(new Date(nowMs), site.timezone);
    return local.hour * 60 + local.minute;
  }, [nowMs, site.timezone]);

  const [editorOpen, setEditorOpen] = useState(false);
  const [requestOpen, setRequestOpen] = useState(false);
  const [requestInitial, setRequestInitial] = useState<ExceptionRequestInitial | null>(null);
  const [workOrderDeviation, setWorkOrderDeviation] = useState<ScheduleDeviation | null>(null);
  const [decision, setDecision] = useState<ExceptionDecisionRequest | null>(null);

  const scheduleQuery = useQuery(siteOperatingScheduleQuery(site.id));
  const windowExceptionsQuery = useQuery(siteOperatingExceptionsWindowQuery(site.id, startDate, endDate));
  const pendingExceptionsQuery = useQuery(siteOperatingExceptionsListQuery(site.id, 'PENDING_APPROVAL'));
  const approvedExceptionsQuery = useQuery(siteOperatingExceptionsListQuery(site.id, 'APPROVED'));
  const tableExceptionsQuery = useQuery(siteOperatingExceptionsListQuery(site.id, search.status));
  const tariffQuery = useQuery(siteTariffQuery(site.id));
  const assetModelQuery = useQuery(siteAssetModelQuery(site.id));

  const monitorTargets = useMemo(
    () => (assetModelQuery.data ? extractSchedulePlantMonitorTargets(assetModelQuery.data) : []),
    [assetModelQuery.data],
  );

  const range = useMemo(() => {
    if (!scheduleQuery.data) return null;
    return resolveEffectiveRange({
      schedule: scheduleQuery.data,
      exceptions: windowExceptionsQuery.data ?? [],
      startDate,
      dayCount: DAY_COUNT,
      timezone: site.timezone,
    });
  }, [scheduleQuery.data, windowExceptionsQuery.data, startDate, site.timezone]);

  const schedule = scheduleQuery.data;
  const isConfigured = Boolean(
    schedule && (schedule.revision > 0 || (windowExceptionsQuery.data ?? []).some((item) => item.status === 'APPROVED')),
  );
  const historyFromMs = range?.startMs ?? 0;
  const historyToMs = range ? Math.min(range.endMs, nowMs) : 0;
  const plantAggregateQuery = useQuery(
    schedulePlantAggregateQuery({
      siteId: site.id,
      timezone: site.timezone,
      csrfToken: principal.session.csrfToken,
      targets: monitorTargets,
      fromMs: historyFromMs,
      toMs: historyToMs,
      enabled:
        canReadTelemetryHistory && range !== null && isConfigured && !windowExceptionsQuery.isError && historyToMs > historyFromMs,
    }),
  );
  const historyRead = Boolean(plantAggregateQuery.data && !plantAggregateQuery.isError && !windowExceptionsQuery.isError);

  const { deviations, actualSegments } = useMemo(() => {
    if (!range || !plantAggregateQuery.data || !historyRead || !isConfigured) {
      return { deviations: [], actualSegments: [] };
    }
    const input = { range, targets: monitorTargets, bucketsByDevice: plantAggregateQuery.data, nowMs };
    const runningBuckets = classifyRunningBuckets(input);
    return {
      deviations: detectUnscheduledRunningDeviations({ ...input, siteId: site.id, runningBuckets }),
      actualSegments: buildActualRunSegments(runningBuckets),
    };
  }, [range, plantAggregateQuery.data, historyRead, isConfigured, monitorTargets, nowMs, site.id]);

  const pendingExceptions = useMemo(() => pendingExceptionsQuery.data ?? [], [pendingExceptionsQuery.data]);
  const pendingByDate = useMemo(
    () => (range ? pendingChangesByDate(range, windowExceptionsQuery.data ?? []) : new Map()),
    [range, windowExceptionsQuery.data],
  );
  const upcomingApproved = useMemo(
    () =>
      (approvedExceptionsQuery.data ?? [])
        .filter((item) => item.endDate >= todayDate)
        .sort((a, b) => a.startDate.localeCompare(b.startDate)),
    [approvedExceptionsQuery.data, todayDate],
  );

  const allKnownExceptions = useMemo(
    () => [
      ...(windowExceptionsQuery.data ?? []),
      ...pendingExceptions,
      ...(approvedExceptionsQuery.data ?? []),
      ...(tableExceptionsQuery.data ?? []),
    ],
    [windowExceptionsQuery.data, pendingExceptions, approvedExceptionsQuery.data, tableExceptionsQuery.data],
  );
  const inspectionTarget = useMemo(
    () => (range ? resolveScheduleInspection(search.inspect, range, deviations, allKnownExceptions) : null),
    [range, search.inspect, deviations, allKnownExceptions],
  );
  const inspectedDeviation = inspectionTarget?.kind === 'deviation' ? inspectionTarget.deviation : null;
  const externalWorkOrdersQuery = useQuery(deviationWorkOrdersQuery(site.id, inspectedDeviation, canListWorkOrders));
  const workOrderDraft = useMemo(
    () => (workOrderDeviation ? buildDeviationWorkOrderDraft(site.id, workOrderDeviation) : null),
    [site.id, workOrderDeviation],
  );

  const historyError = plantAggregateQuery.isError || assetModelQuery.isError || windowExceptionsQuery.isError;
  const summary = range && isConfigured
    ? buildScheduleSummary({
        range,
        todayDate,
        nowMs,
        timezone: site.timezone,
        deviations,
        historyState: !canReadTelemetryHistory ? 'forbidden' : historyError ? 'error' : historyRead ? 'read' : 'loading',
        pendingExceptions,
      })
    : null;

  const setInspect = (id: string | undefined) => {
    void navigate({ search: (prev) => ({ ...prev, inspect: id }) });
  };
  const setAnchor = (next: string) => {
    void navigate({ search: (prev) => ({ ...prev, date: next === todayDate ? undefined : next, inspect: undefined }) });
  };

  if (scheduleQuery.isError) {
    return (
      <PageSkeleton
        header={{ title: '运行计划' }}
        main={
          <StateCard
            tone="danger"
            title={<h2 className="text-base font-semibold">无法读取站点运行计划</h2>}
            description={scheduleErrorMessage(scheduleQuery.error, '请检查网络连接或稍后重试', 'schedule')}
          >
            <Button variant="outline" size="sm" onClick={() => void scheduleQuery.refetch()}>
              重试
            </Button>
          </StateCard>
        }
      />
    );
  }

  const readOnly = !canManageSchedule && !canRequestException;
  const retryHistory = () => {
    if (assetModelQuery.isError) void assetModelQuery.refetch();
    if (plantAggregateQuery.isError) void plantAggregateQuery.refetch();
    if (windowExceptionsQuery.isError) void windowExceptionsQuery.refetch();
  };

  return (
    <>
      <PageSkeleton
        header={{
          title: '运行计划',
          description: readOnly ? `${site.displayName} · 只读查看` : site.displayName,
          actions: (
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center rounded-lg border border-border bg-card p-0.5 shadow-xs">
                <Button type="button" variant="ghost" size="icon-sm" aria-label="往前一周" onClick={() => setAnchor(addCalendarDays(anchorDate, -7))}>
                  <ChevronLeft />
                </Button>
                <span className="px-2 font-mono text-xs text-secondary-foreground">
                  {startDate.slice(5)} 至 {endDate.slice(5)}
                </span>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="往后一周" onClick={() => setAnchor(addCalendarDays(anchorDate, 7))}>
                  <ChevronRight />
                </Button>
              </div>
              {anchorDate !== todayDate ? (
                <Button type="button" variant="outline" size="sm" onClick={() => setAnchor(todayDate)}>
                  回到今天
                </Button>
              ) : null}
              {canRequestException ? (
                <Button
                  size="sm"
                  title={!isConfigured ? '建议先配置每周规则后再申请运行例外，也可提前登记特殊日期' : undefined}
                  onClick={() => {
                    setRequestInitial(null);
                    setRequestOpen(true);
                  }}
                >
                  <Plus data-icon="inline-start" />
                  申请运行例外
                </Button>
              ) : null}
            </div>
          ),
        }}
        status={
          summary
            ? {
                tone: summary.status.tone,
                text: summary.status.text,
                ...(summary.status.tone !== 'normal' && historyError
                  ? { action: <Button type="button" variant="link" size="xs" onClick={retryHistory}>重试</Button> }
                  : {}),
              }
            : undefined
        }
        metrics={summary?.metrics}
        main={
          !schedule || !range ? (
            <Skeleton className="h-[600px] w-full rounded-xl" />
          ) : !isConfigured ? (
            <Panel>
              <StateCard
                icon={CalendarClock}
                tone="primary"
                title={<h2 className="text-base font-semibold">尚未配置每周规则</h2>}
                description="配置每周供冷时段后，平台按每 15 分钟历史读数检查停机时段是否存在开机记录。平台不会按计划自动启停设备。"
              >
                <div className="flex flex-col items-center gap-2">
                  {canManageSchedule ? (
                    <Button size="sm" onClick={() => setEditorOpen(true)}>
                      <Plus data-icon="inline-start" />
                      配置每周规则
                    </Button>
                  ) : (
                    <p className="text-xs text-muted-foreground">当前账号为只读权限，请联系运维主管或管理员配置每周规则。</p>
                  )}
                  {canRequestException ? (
                    <p className="text-xs text-muted-foreground">建议先配置每周规则；如需提前登记节假日或临时加班等特殊日期，也可点击右上角「申请运行例外」。</p>
                  ) : null}
                </div>
              </StateCard>
            </Panel>
          ) : (
            <ScheduleRangeTimeline
              range={range}
              todayDate={todayDate}
              nowMinute={nowMinute}
              deviations={deviations}
              actualSegments={actualSegments}
              historyRead={historyRead}
              pendingByDate={pendingByDate}
              inspectedId={search.inspect}
              onInspect={(id) => setInspect(search.inspect === id ? undefined : id)}
            />
          )
        }
        aside={
          schedule && isConfigured ? (
            <>
              <WeeklyRuleCard schedule={schedule} canManageSchedule={canManageSchedule} onEdit={() => setEditorOpen(true)} />
              <ExceptionsSummaryCard
                pending={pendingExceptions}
                upcoming={upcomingApproved}
                onInspect={(exceptionId) => setInspect(`exception:${exceptionId}`)}
              />
            </>
          ) : undefined
        }
        detail={
          <ScheduleExceptionsTab
            timezone={site.timezone}
            currentPrincipalId={principal.principalId}
            items={tableExceptionsQuery.data ?? []}
            isLoading={tableExceptionsQuery.isLoading}
            isError={tableExceptionsQuery.isError}
            error={tableExceptionsQuery.error}
            statusFilter={search.status}
            page={search.page ?? 1}
            pageSize={search.pageSize ?? 20}
            canManageSchedule={canManageSchedule}
            onRetry={() => void tableExceptionsQuery.refetch()}
            onStatusFilterChange={(next: OperatingExceptionStatus | undefined) => {
              void navigate({ search: (prev) => ({ ...prev, status: next, page: undefined }), hash: 'schedule-exceptions' });
            }}
            onPageChange={(nextPage) => {
              void navigate({ search: (prev) => ({ ...prev, page: nextPage <= 1 ? undefined : nextPage }), hash: 'schedule-exceptions' });
            }}
            onDecide={(item, nextDecision) => setDecision({ item, decision: nextDecision })}
          />
        }
      />

      {range ? (
        <ScheduleInspectorDrawer
          siteId={site.id}
          timezone={site.timezone}
          target={inspectionTarget}
          range={range}
          tariff={tariffQuery.data ?? null}
          monitorTargets={monitorTargets}
          externalWorkOrders={externalWorkOrdersQuery.data?.items ?? []}
          canManageSchedule={canManageSchedule}
          canRequestException={canRequestException}
          canCreateWorkOrder={canCreateWorkOrder}
          currentPrincipalId={principal.principalId}
          onDecide={setDecision}
          onClose={() => setInspect(undefined)}
          onOpenEditor={() => setEditorOpen(true)}
          onCreateDeviationWorkOrder={(deviation) => setWorkOrderDeviation(deviation)}
          onRequestOvertimeForDate={(date) => {
            setRequestInitial({ kind: 'OVERTIME_COOLING', startDate: date, endDate: date });
            setRequestOpen(true);
          }}
        />
      ) : null}

      <ExceptionDecisionDialog
        siteId={site.id}
        csrfToken={principal.session.csrfToken}
        request={decision}
        onClose={() => setDecision(null)}
      />

      {schedule && canManageSchedule ? (
        <ScheduleEditorDialog
          open={editorOpen}
          onOpenChange={setEditorOpen}
          siteId={site.id}
          csrfToken={principal.session.csrfToken}
          schedule={schedule}
          onReloadLatest={async () => {
            const refreshed = await scheduleQuery.refetch();
            return refreshed.data;
          }}
        />
      ) : null}

      {canRequestException ? (
        <ExceptionRequestDialog
          open={requestOpen}
          onOpenChange={setRequestOpen}
          siteId={site.id}
          csrfToken={principal.session.csrfToken}
          defaultDate={todayDate}
          initial={requestInitial}
          canManageSchedule={canManageSchedule}
        />
      ) : null}

      {workOrderDeviation && workOrderDraft ? (
        <CreateWorkOrderDialog
          open={workOrderDeviation !== null}
          onOpenChange={(open) => {
            if (!open) setWorkOrderDeviation(null);
          }}
          title="要为此段计划外开机创建核查工单吗？"
          initial={workOrderDraft.initial}
          sourceReferences={workOrderDraft.sourceReferences}
          onCreated={() => {
            void queryClient.invalidateQueries({ queryKey: workOrderKeys.all(site.id) });
            notifySuccess('已创建计划外开机核查工单');
          }}
        />
      ) : null}
    </>
  );
}
