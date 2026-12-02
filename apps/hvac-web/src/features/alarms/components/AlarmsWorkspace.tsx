import { useCallback, useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { RefreshCw } from 'lucide-react';
import { PanelLink } from '@/blocks/panel';
import { PageSkeleton } from '@/components/hvac/page-skeleton';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useDeviceNames } from '@/features/assets/use-device-names';
import { useDebouncedCallback } from '@/hooks/use-debounced-callback';
import { useNow } from '@/hooks/use-now';
import { cn } from '@/lib/utils';
import {
  activeAlarmsQuery,
  alarmHistoryQuery,
  alarmKeys,
  listAlarms,
  type Alarm,
  type AlarmListFilter,
} from '../alarm-api';
import { alarmPageStatus, alarmsByDevice, alarmsInWindow, meanTimeToClear } from '../alarm-history';
import { siteAlarmRulesBundleQuery } from '../alarm-rules';
import { sortAlarmsForOperators } from '../alarm-presentation';
import { buildAlarmTimeline, mergeAlarms, timelineTicks } from '../alarm-timeline';
import { useAlarmActions } from '../use-alarm-actions';
import { AlarmDetailPane } from './AlarmDetailPane';
import { AlarmNowPanel, type AlarmHistorySummary } from './AlarmNowPanel';
import { AlarmQueueTable, type AlarmView } from './AlarmQueueTable';
import { AlarmRulesTable } from './AlarmRulesTable';
import { AlarmTimelinePanel } from './AlarmTimelinePanel';

const siteRoute = getRouteApi('/_app/_site');
const pageRoute = getRouteApi('/_app/_site/operations/alarms');

const VIEW_FILTERS: Readonly<Record<AlarmView, AlarmListFilter>> = {
  active: { condition: 'ACTIVE' },
  unack: { condition: 'ACTIVE', acknowledged: false },
  suppressed: { condition: 'ACTIVE', suppressed: true },
  cleared: { condition: 'CLEARED' },
  all: {},
};

// The Alarm owner has no stream yet; lists follow it on a short interval.
const REFRESH_MS = 15_000;
const INITIAL_ALARM_CURSOR: string | undefined = undefined;
const FILTER_AUTO_PAGE_LIMIT = 10;

/** Waiting first (nobody acknowledged it), then followed up, then cleared; worst first inside each. */
function queueOrder(alarms: readonly Alarm[]): Alarm[] {
  const sorted = sortAlarmsForOperators(alarms);
  const rank = (alarm: Alarm) => (alarm.condition === 'CLEARED' ? 2 : alarm.acknowledgement ? 1 : 0);
  return sorted.map((alarm, index) => ({ alarm, index })).sort((left, right) => rank(left.alarm) - rank(right.alarm) || left.index - right.index).map(({ alarm }) => alarm);
}

/**
 * The 告警 page answers "what waits on me, and is it one problem or several?" (DESIGN.md §5.3, 工作队列). The status
 * row counts the alarms nobody has acknowledged; the timeline shows which device raised what and when, with alarms
 * of one incident boxed together; the table under it is the full work list; the right column holds the waiting
 * alarms with their first step. An alarm opens in the side sheet (`?inspect=`).
 */
export function AlarmsWorkspace() {
  const { site, principal } = siteRoute.useRouteContext();
  const search = pageRoute.useSearch();
  const navigate = useNavigate({ from: '/operations/alarms' });
  const view = search.view ?? 'active';
  const timeWindow = search.window ?? '24h';
  const severities = useMemo(() => search.severity ?? [], [search.severity]);
  const deviceNames = useDeviceNames(site.id);
  const deviceName = useCallback((deviceId: string | null) => (deviceId ? deviceNames.get(deviceId) ?? '未登记设备' : '站点'), [deviceNames]);
  const myId = principal.principalId;
  const capabilities = principal.authorization.capabilities;
  const canManage = capabilities.includes('schedule.manage');
  const now = useNow(30_000);
  const { acknowledge, canCreateWorkOrder } = useAlarmActions();
  const [searchDraft, setSearchDraft] = useState(search.q ?? '');
  const [creatingWorkOrder, setCreatingWorkOrder] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [cursor, setCursor] = useState<string | undefined>(search.inspect);

  const active = useQuery(activeAlarmsQuery(site.id));
  const history = useQuery(alarmHistoryQuery(site.id));
  const rules = useQuery(siteAlarmRulesBundleQuery(site.id));
  const showingRules = search.tab === 'rules';
  const filter = VIEW_FILTERS[view];
  const list = useInfiniteQuery({
    queryKey: alarmKeys.list(site.id, filter),
    queryFn: ({ pageParam, signal }) => listAlarms(site.id, filter, pageParam, signal),
    initialPageParam: INITIAL_ALARM_CURSOR,
    getNextPageParam: (page) => (page.hasMore ? page.nextCursor ?? undefined : undefined),
    placeholderData: keepPreviousData,
    refetchInterval: REFRESH_MS,
  });

  const setSearch = useCallback(
    (patch: Partial<Omit<typeof search, 'site'>>) =>
      void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true }),
    [navigate],
  );
  const commitQuery = useDebouncedCallback((q: string) => setSearch({ q: q || undefined }), 250);
  const openAlarm = useCallback((alarmId: string) => { setCursor(alarmId); setSearch({ inspect: alarmId }); }, [setSearch]);
  const startWorkOrder = useCallback((alarmId: string) => { setCreatingWorkOrder(true); openAlarm(alarmId); }, [openAlarm]);

  const loaded = useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data]);
  const query = (search.q ?? '').trim().toLowerCase();
  const alarms = useMemo(() => queueOrder(loaded.filter((alarm) =>
    (severities.length === 0 || severities.includes(alarm.currentSeverity))
    && (!search.device || alarm.deviceId === search.device)
    && (!query || [alarm.title, alarm.summary, deviceName(alarm.deviceId ?? null)].some((text) => text?.toLowerCase().includes(query))))),
  [loaded, severities, search.device, query, deviceName]);

  const activeItems = useMemo(() => active.data?.items ?? [], [active.data]);
  const waiting = useMemo(() => queueOrder(activeItems.filter((alarm) => !alarm.acknowledgement)), [activeItems]);
  const days = history.data?.days ?? 14;
  const windowed = useMemo(() => (history.data ? alarmsInWindow(history.data.alarms, site.timezone, days, now) : undefined), [history.data, site.timezone, days, now]);
  const timeline = useMemo(() => buildAlarmTimeline(mergeAlarms(history.data?.alarms, loaded, active.data?.items), timeWindow, now), [history.data, loaded, active.data, timeWindow, now]);
  const ticks = useMemo(() => timelineTicks(timeWindow, timeline.from, timeline.to, site.timezone), [timeWindow, timeline.from, timeline.to, site.timezone]);
  const filtered = severities.length > 0 || Boolean(search.device) || Boolean(query);
  const cursorId = cursor && alarms.some((alarm) => alarm.alarmId === cursor) ? cursor : alarms[0]?.alarmId;

  const loadedPages = list.data?.pages.length ?? 0;
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = list;

  // Severity, device and text filters run over loaded rows, capped so deep histories never loop unboundedly.
  useEffect(() => {
    if (filtered && hasNextPage && !isFetchingNextPage && !isFetchNextPageError && loadedPages < FILTER_AUTO_PAGE_LIMIT) {
      void fetchNextPage();
    }
  }, [filtered, hasNextPage, isFetchingNextPage, isFetchNextPageError, loadedPages, fetchNextPage]);

  // J / K move through the list, Enter opens the alarm, A acknowledges, C raises a work order. Keys typed into a
  // field, during IME composition or while the side sheet is open are left alone.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        showingRules
        || search.inspect
        || event.isComposing
        || event.keyCode === 229
        || event.metaKey
        || event.ctrlKey
        || event.altKey
        || target?.closest('input, textarea, select, button, a, [contenteditable], [role="dialog"], [role="alertdialog"]')
      ) {
        return;
      }
      const index = alarms.findIndex((alarm) => alarm.alarmId === cursorId);
      const current = alarms[index];
      const key = event.key.toLowerCase();
      if ((key === 'j' || key === 'k') && alarms.length > 0) {
        event.preventDefault();
        const next = alarms[Math.min(alarms.length - 1, Math.max(0, index + (key === 'j' ? 1 : -1)))]!;
        setCursor(next.alarmId);
        document.getElementById(`alarm-${next.alarmId}`)?.scrollIntoView({ block: 'nearest' });
      } else if (key === 'enter' && current) {
        event.preventDefault();
        openAlarm(current.alarmId);
      } else if (key === 'a' && current && current.condition === 'ACTIVE' && !current.acknowledgement && !acknowledge.isPending) {
        event.preventDefault();
        acknowledge.mutate({ alarm: current, comment: '' });
      } else if (key === 'c' && current && canCreateWorkOrder) {
        event.preventDefault();
        startWorkOrder(current.alarmId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showingRules, search.inspect, alarms, cursorId, openAlarm, startWorkOrder, acknowledge.isPending, acknowledge.mutate, canCreateWorkOrder]);

  const readingMore = filtered && hasNextPage && !isFetchNextPageError && loadedPages < FILTER_AUTO_PAGE_LIMIT;
  const counts: Partial<Record<AlarmView, number>> = active.data
    ? { active: activeItems.length, unack: waiting.length, suppressed: activeItems.filter((alarm) => Boolean(alarm.suppression)).length }
    : {};
  const status = showingRules ? null : alarmPageStatus(active.data?.items, { pending: active.isPending, failed: active.isError });
  const top = windowed ? alarmsByDevice(windowed)[0] : undefined;
  const historySummary: AlarmHistorySummary | null = windowed ? {
    days,
    raised: windowed.length,
    meanTimeToClear: meanTimeToClear(windowed),
    topDevice: top ? { name: deviceName(top.deviceId), count: top.count, onFilter: () => setSearch({ device: top.deviceId, view: 'all', inspect: undefined }) } : null,
  } : null;
  const refreshAll = () => {
    setRefreshing(true);
    void Promise.allSettled([active.refetch(), list.refetch(), history.refetch(), rules.refetch()]).then(() => setRefreshing(false));
  };

  return (
    <>
      <PageSkeleton
        header={{
          title: '告警',
          description: site.displayName,
          actions: (
            <>
              {showingRules && canManage ? (
                <PanelLink to="/system" search={{ tab: 'governance', site: site.id, section: 'alarms' }}>
                  告警通知与发送失败记录
                </PanelLink>
              ) : null}
              <Tabs value={showingRules ? 'rules' : 'alarms'} onValueChange={(value) => setSearch({ tab: value === 'rules' ? 'rules' : undefined })}>
                <TabsList aria-label="告警页视图">
                  <TabsTrigger value="alarms">告警记录</TabsTrigger>
                  <TabsTrigger value="rules">
                    正在生效的规则
                    {rules.data ? <span className="font-mono text-micro text-subtle-foreground">{rules.data.items.length}</span> : null}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
              <Button variant="outline" size="icon" aria-label={refreshing ? '正在刷新' : '刷新'} title="刷新" disabled={refreshing} onClick={refreshAll}>
                <RefreshCw aria-hidden="true" className={cn(refreshing && 'animate-spin motion-reduce:animate-none')} />
              </Button>
            </>
          ),
        }}
        {...(status ? {
          status: {
            tone: status.tone,
            text: status.text,
            ...(status.unacknowledged > 0 && view !== 'unack' ? {
              action: <PanelLink to="/operations/alarms" search={(previous) => ({ ...previous, view: 'unack' as const, inspect: undefined })}>只看未确认</PanelLink>,
            } : {}),
          },
        } : {})}
        asideFrom="5xl"
        main={showingRules ? (
          <AlarmRulesTable
            key={site.id}
            siteId={site.id}
            canManage={canManage}
            canReadGatewayShadow={capabilities.includes('device.read')}
            canManageGatewayShadow={capabilities.includes('device.write')}
            csrfToken={principal.session.csrfToken}
            timeZone={site.timezone}
          />
        ) : (
          <>
            <AlarmTimelinePanel
              timeline={timeline}
              ticks={ticks}
              window={timeWindow}
              onWindowChange={(next) => setSearch({ window: next })}
              deviceName={deviceName}
              selectedId={search.inspect}
              onSelect={openAlarm}
              timeZone={site.timezone}
              isPending={history.isPending && active.isPending}
            />
            <AlarmQueueTable
              alarms={alarms}
              view={view}
              counts={counts}
              onViewChange={(next) => setSearch({ view: next, inspect: undefined })}
              query={searchDraft}
              onQueryChange={(next) => { setSearchDraft(next); commitQuery(next.trim()); }}
              severities={severities}
              onSeveritiesChange={(next) => setSearch({ severity: next.length > 0 ? next : undefined })}
              deviceFilter={search.device ? deviceName(search.device) : null}
              onClearDevice={() => setSearch({ device: undefined })}
              onClearFilters={() => { setSearchDraft(''); setSearch({ severity: undefined, device: undefined, q: undefined }); }}
              filtered={filtered}
              state={{
                isPending: list.isPending,
                error: list.error,
                readingMore,
                reachedAutoPageCap: filtered && hasNextPage && !isFetchNextPageError && loadedPages >= FILTER_AUTO_PAGE_LIMIT,
                loadedPages,
                hasNextPage,
                isFetchingNextPage,
                isFetchNextPageError,
                fetchNextPage: () => void fetchNextPage(),
              }}
              cursorId={cursorId}
              openId={search.inspect}
              onOpen={openAlarm}
              deviceName={deviceName}
              myId={myId}
              now={now}
              timeZone={site.timezone}
              emptyCaption={windowed && windowed.length > 0 ? `近 ${days} 天触发 ${windowed.length} 条，已全部处理` : `近 ${days} 天没有触发告警`}
            />
          </>
        )}
        {...(showingRules ? {} : {
          aside: (
            <AlarmNowPanel
              waiting={waiting}
              isPending={active.isPending}
              isError={active.isError}
              onRetry={() => void active.refetch()}
              deviceName={deviceName}
              now={now}
              onOpen={openAlarm}
              onAcknowledge={(alarm) => acknowledge.mutate({ alarm, comment: '' })}
              acknowledging={acknowledge.isPending ? acknowledge.variables?.alarm.alarmId ?? null : null}
              onCreateWorkOrder={startWorkOrder}
              canCreateWorkOrder={canCreateWorkOrder}
              onShowAll={() => setSearch({ view: 'unack', inspect: undefined })}
              history={historySummary}
            />
          ),
        })}
      />
      {/* Not modal: the list and timeline stay usable beside the open alarm, so another row opens in its place. */}
      <Sheet modal={false} open={Boolean(search.inspect) && !showingRules} onOpenChange={(open) => { if (!open) { setCreatingWorkOrder(false); setSearch({ inspect: undefined }); } }}>
        <SheetContent side="right" className="w-full gap-0 p-0 data-[side=right]:sm:max-w-sheet-wide" onInteractOutside={(event) => event.preventDefault()}>
          <SheetTitle className="sr-only">告警详情</SheetTitle>
          <SheetDescription className="sr-only">所选告警的状态、处理记录和可执行的操作</SheetDescription>
          <AlarmDetailPane
            alarmId={search.inspect}
            empty={false}
            deviceNames={deviceNames}
            creatingWorkOrder={creatingWorkOrder}
            onCreatingWorkOrderChange={setCreatingWorkOrder}
          />
        </SheetContent>
      </Sheet>
    </>
  );
}

