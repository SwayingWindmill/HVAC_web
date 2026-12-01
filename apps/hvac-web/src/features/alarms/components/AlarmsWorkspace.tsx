import { useCallback, useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { CircleCheck, RefreshCw, Search, X } from 'lucide-react';
import { Panel, PanelLink } from '@/blocks/panel';
import { PageSkeleton, type BigNumber } from '@/components/hvac/page-skeleton';
import { SeverityMark } from '@/components/severity-mark';
import { Button } from '@/components/ui/button';
import {
  Faceted,
  FacetedBadgeList,
  FacetedContent,
  FacetedEmpty,
  FacetedGroup,
  FacetedItem,
  FacetedList,
  FacetedTrigger,
} from '@/components/ui/faceted';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Kbd } from '@/components/ui/kbd';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useDeviceNames } from '@/features/assets/use-device-names';
import { useDebouncedCallback } from '@/hooks/use-debounced-callback';
import { useNow } from '@/hooks/use-now';
import { formatRelative, formatTime, personLabel } from '@/lib/operator-format';
import { isOneOf } from '@/lib/typed';
import { cn } from '@/lib/utils';
import {
  activeAlarmsQuery,
  alarmHistoryQuery,
  alarmKeys,
  listAlarms,
  type Alarm,
  type AlarmListFilter,
  type AlarmSeverity,
} from '../alarm-api';
import { alarmDailyCounts, alarmPageStatus, alarmsByDevice, alarmsInWindow, meanTimeToClear, oldestUnacknowledged, type DailyAlarmCounts } from '../alarm-history';
import { siteAlarmRulesBundleQuery } from '../alarm-rules';
import {
  formatDuration,
  formatSpan,
  SEVERITY_LABELS,
  SEVERITY_LEVEL,
  SEVERITY_ORDER,
  sortAlarmsForOperators,
} from '../alarm-presentation';
import { useAlarmActions } from '../use-alarm-actions';
import { edgeSourceLabel } from '../alarm-operations';
import { AlarmDetailPane } from './AlarmDetailPane';
import { AlarmGroupHeader, AlarmListRow } from './AlarmListRow';
import { AlarmRulesTable } from './AlarmRulesTable';

const siteRoute = getRouteApi('/_app/_site');
const pageRoute = getRouteApi('/_app/_site/operations/alarms');

export type AlarmView = 'active' | 'unack' | 'suppressed' | 'cleared' | 'all';

const VIEWS: readonly { readonly value: AlarmView; readonly label: string; readonly filter: AlarmListFilter }[] = [
  { value: 'active', label: '活动', filter: { condition: 'ACTIVE' } },
  { value: 'unack', label: '未确认', filter: { condition: 'ACTIVE', acknowledged: false } },
  { value: 'suppressed', label: '已抑制', filter: { condition: 'ACTIVE', suppressed: true } },
  { value: 'cleared', label: '已恢复', filter: { condition: 'CLEARED' } },
  { value: 'all', label: '全部', filter: {} },
];

// The Alarm owner has no stream yet; lists follow it on a short interval.
const REFRESH_MS = 15_000;

/** The rows of the list, grouped the way an operator triages them. */
function groupAlarms(alarms: readonly Alarm[]): { readonly label: string; readonly alarms: readonly Alarm[] }[] {
  const groups = [
    { label: '未确认 · 等待有人跟进', alarms: alarms.filter((alarm) => alarm.condition === 'ACTIVE' && !alarm.acknowledgement) },
    { label: '已确认 · 跟进中', alarms: alarms.filter((alarm) => alarm.condition === 'ACTIVE' && alarm.acknowledgement) },
    { label: '已恢复', alarms: alarms.filter((alarm) => alarm.condition === 'CLEARED') },
  ];
  return groups.filter((group) => group.alarms.length > 0);
}

/** Fourteen slim bars, one per Site-local day, today lit: the trend beside the count, not a chart of its own. */
function DailyBars({ daily }: { readonly daily: readonly DailyAlarmCounts[] }) {
  const totals = daily.map((row) => SEVERITY_ORDER.reduce((sum, severity) => sum + row[severity], 0));
  const peak = Math.max(1, ...totals);
  return (
    <span className="inline-flex h-3.5 w-16 items-end gap-px" role="img" aria-label={`每天新触发：${daily.map((row, index) => `${row.label} ${totals[index]} 条`).join('，')}`}>
      {daily.map((row, index) => (
        <span
          key={row.day}
          className={cn('min-h-px flex-1 rounded-xs', totals[index] === 0 ? 'bg-chart-grid' : index === daily.length - 1 ? 'bg-chart-1' : 'bg-chart-5')}
          style={{ height: `${(totals[index]! / peak) * 100}%` }}
        />
      ))}
    </span>
  );
}

// A link under a big number: one line, cut with an ellipsis so a long alarm title or device name never spills into the next number.
const COMPARE_LINK = 'block truncate rounded-sm font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring-soft';

/**
 * The page's four numbers (DESIGN.md §5.1): how many alarms came in lately and how fast they clear, which one has
 * waited longest, and which device raises the most. The counts per view stay on the list's tabs, where they belong.
 */
function alarmMetrics({ windowed, historyFailed, active, days, timeZone, now, deviceNames }: {
  readonly windowed: readonly Alarm[] | undefined;
  readonly historyFailed: boolean;
  readonly active: readonly Alarm[] | undefined;
  readonly days: number;
  readonly timeZone: string;
  readonly now: number;
  readonly deviceNames: ReadonlyMap<string, string>;
}): BigNumber[] {
  const historyMissing = historyFailed ? '近期记录暂时读不到' : '读取中';
  const daily = windowed ? alarmDailyCounts(windowed, timeZone, days, now) : [];
  const today = daily.at(-1);
  const todayCount = today ? SEVERITY_ORDER.reduce((sum, severity) => sum + today[severity], 0) : 0;
  const mttr = windowed ? meanTimeToClear(windowed) : null;
  const cleared = windowed?.filter((alarm) => alarm.condition === 'CLEARED').length ?? 0;
  const top = windowed ? alarmsByDevice(windowed)[0] : undefined;
  const oldest = active ? oldestUnacknowledged(active) : null;
  return [
    {
      key: 'raised',
      label: `近 ${days} 天新触发`,
      value: windowed ? String(windowed.length) : null,
      unit: '条',
      missingReason: historyMissing,
      compare: <span className="inline-flex items-center gap-2 whitespace-nowrap"><DailyBars daily={daily} />今日 {todayCount} 条</span>,
    },
    {
      key: 'recovery',
      label: '平均恢复时长',
      value: mttr === null ? null : formatSpan(mttr),
      missingReason: windowed ? `近 ${days} 天没有已恢复的告警` : historyMissing,
      compare: `近 ${days} 天恢复 ${cleared} 条`,
    },
    {
      key: 'oldest',
      label: '最久未确认',
      value: oldest ? formatDuration(oldest.firstOccurredAt, undefined, now) : null,
      missingReason: active ? '没有未确认的告警' : '读取中',
      ...(oldest ? {
        compare: (
          <Link from="/operations/alarms" to="/operations/alarms" search={(previous) => ({ ...previous, view: 'unack' as const, inspect: oldest.alarmId })} title={oldest.title} className={COMPARE_LINK}>
            {oldest.title}
          </Link>
        ),
      } : {}),
    },
    {
      key: 'device',
      label: '告警最多的设备',
      value: top ? String(top.count) : null,
      unit: '条',
      missingReason: !windowed ? historyMissing : windowed.length > 0 ? '都是站点级告警' : `近 ${days} 天没有设备告警`,
      ...(top ? {
        compare: (
          <Link from="/operations/alarms" to="/operations/alarms" search={(previous) => ({ ...previous, device: top.deviceId, view: 'all' as const, inspect: undefined })} className={COMPARE_LINK}>
            只看 {deviceNames.get(top.deviceId) ?? '未登记设备'}
          </Link>
        ),
      } : {}),
    },
  ];
}

const INITIAL_ALARM_CURSOR: string | undefined = undefined;
const FILTER_AUTO_PAGE_LIMIT = 10;

export function AlarmsWorkspace() {
  const { site, principal } = siteRoute.useRouteContext();
  const search = pageRoute.useSearch();
  const navigate = useNavigate({ from: '/operations/alarms' });
  const view = search.view ?? 'active';
  const severities = useMemo(() => search.severity ?? [], [search.severity]);
  const deviceNames = useDeviceNames(site.id);
  const myId = principal.principalId;
  const canManage = principal.authorization.capabilities.includes('schedule.manage');
  const canReadGatewayShadow = principal.authorization.capabilities.includes('device.read');
  const canManageGatewayShadow = principal.authorization.capabilities.includes('device.write');
  const now = useNow(30_000);
  const { acknowledge, canCreateWorkOrder } = useAlarmActions();
  const [searchDraft, setSearchDraft] = useState(search.q ?? '');
  const [creatingWorkOrder, setCreatingWorkOrder] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const active = useQuery(activeAlarmsQuery(site.id));
  const history = useQuery(alarmHistoryQuery(site.id));
  const rules = useQuery(siteAlarmRulesBundleQuery(site.id));
  const showingRules = search.tab === 'rules';
  const filter = VIEWS.find((candidate) => candidate.value === view)!.filter;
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

  const loaded = useMemo(() => sortAlarmsForOperators(list.data?.pages.flatMap((page) => page.items) ?? []), [list.data]);
  const query = (search.q ?? '').trim().toLowerCase();
  const alarms = useMemo(() => loaded.filter((alarm) =>
    (severities.length === 0 || severities.includes(alarm.currentSeverity))
    && (!search.device || alarm.deviceId === search.device)
    && (!query || [alarm.title, alarm.summary, alarm.deviceId ? deviceNames.get(alarm.deviceId) : '站点']
      .some((text) => text?.toLowerCase().includes(query)))), [loaded, severities, search.device, query, deviceNames]);
  const groups = useMemo(() => groupAlarms(alarms), [alarms]);
  const ordered = useMemo(() => groups.flatMap((group) => group.alarms), [groups]);

  const activeItems = active.data?.items ?? [];
  const unacknowledged = activeItems.filter((alarm) => !alarm.acknowledgement);
  const suppressedItems = activeItems.filter((alarm) => Boolean(alarm.suppression));
  const days = history.data?.days ?? 14;
  const windowed = useMemo(() => (history.data ? alarmsInWindow(history.data.alarms, site.timezone, days, now) : undefined), [history.data, site.timezone, days, now]);
  const filtered = severities.length > 0 || Boolean(search.device) || Boolean(query);
  const selectedId = search.inspect ?? ordered[0]?.alarmId;
  const selected = ordered.find((alarm) => alarm.alarmId === selectedId);

  const loadedPages = list.data?.pages.length ?? 0;
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = list;

  // Severity, device and text filters run over loaded rows, capped so deep histories never loop unboundedly.
  useEffect(() => {
    if (filtered && hasNextPage && !isFetchingNextPage && !isFetchNextPageError && loadedPages < FILTER_AUTO_PAGE_LIMIT) {
      void fetchNextPage();
    }
  }, [filtered, hasNextPage, isFetchingNextPage, isFetchNextPageError, loadedPages, fetchNextPage]);

  // J / K move through the list, A acknowledges, C raises a work order; typing in a field or IME composition is left alone.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        showingRules
        || event.isComposing
        || event.keyCode === 229
        || event.metaKey
        || event.ctrlKey
        || event.altKey
        || target?.closest('input, textarea, select, [contenteditable], [role="dialog"], [role="alertdialog"]')
      ) {
        return;
      }
      const index = ordered.findIndex((alarm) => alarm.alarmId === selectedId);
      const key = event.key.toLowerCase();
      if ((key === 'j' || key === 'k') && ordered.length > 0) {
        event.preventDefault();
        const next = ordered[Math.min(ordered.length - 1, Math.max(0, index + (key === 'j' ? 1 : -1)))];
        setSearch({ inspect: next.alarmId });
        document.getElementById(`alarm-${next.alarmId}`)?.scrollIntoView({ block: 'nearest' });
      } else if (key === 'a' && selected && !selected.acknowledgement && !acknowledge.isPending) {
        event.preventDefault();
        acknowledge.mutate({ alarm: selected, comment: '' });
      } else if (key === 'c' && selected && canCreateWorkOrder) {
        event.preventDefault();
        setCreatingWorkOrder(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showingRules, ordered, selectedId, selected, setSearch, acknowledge.isPending, acknowledge.mutate, canCreateWorkOrder]);

  const readingMore = filtered && hasNextPage && !isFetchNextPageError && loadedPages < FILTER_AUTO_PAGE_LIMIT;
  const reachedAutoPageCap = filtered && hasNextPage && !isFetchNextPageError && loadedPages >= FILTER_AUTO_PAGE_LIMIT;
  const counts: Partial<Record<AlarmView, number>> = active.data
    ? { active: activeItems.length, unack: unacknowledged.length, suppressed: suppressedItems.length }
    : {};

  const status = showingRules ? null : alarmPageStatus(active.data?.items, { pending: active.isPending, failed: active.isError });
  const metrics = showingRules ? undefined : alarmMetrics({
    windowed,
    historyFailed: history.isError,
    active: active.data?.items,
    days,
    timeZone: site.timezone,
    now,
    deviceNames,
  });
  const refreshAll = () => {
    setRefreshing(true);
    void Promise.allSettled([active.refetch(), list.refetch(), history.refetch(), rules.refetch()]).then(() => setRefreshing(false));
  };

  return (
    <PageSkeleton
      fixed={!showingRules}
      header={{
        title: '告警',
        description: site.displayName,
        actions: (
          <>
            {showingRules && canManage ? (
              <PanelLink to="/system" search={{ tab: 'governance', site: site.id, section: 'alarms' }}>
                路由与动作死信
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
      metrics={metrics}
      main={showingRules ? (
        <AlarmRulesTable
          key={site.id}
          siteId={site.id}
          canManage={canManage}
          canReadGatewayShadow={canReadGatewayShadow}
          canManageGatewayShadow={canManageGatewayShadow}
          csrfToken={principal.session.csrfToken}
          timeZone={site.timezone}
        />
      ) : (
        <Panel aria-label="告警处理" className="grid min-h-[520px] grid-cols-1 @4xl/main:min-h-0 @4xl/main:grid-cols-[360px_minmax(0,1fr)] @6xl/main:grid-cols-[420px_minmax(0,1fr)]">
          <div className="flex max-h-[420px] min-h-0 flex-col border-b @4xl/main:max-h-none @4xl/main:border-r @4xl/main:border-b-0">
            <ToggleGroup
              type="single"
              value={view}
              onValueChange={(value) => {
                const matched = VIEWS.find((option) => option.value === value);
                if (matched) setSearch({ view: matched.value, inspect: undefined });
              }}
              aria-label="告警范围"
              className="h-11 w-full justify-start gap-5 overflow-x-auto rounded-none border-b border-divider px-4"
            >
              {VIEWS.map((option) => (
                <ToggleGroupItem
                  key={option.value}
                  value={option.value}
                  className="h-full flex-none gap-1.5 rounded-none border-0 px-0 text-sm font-medium text-muted-foreground shadow-[inset_0_-2px_0_transparent] hover:bg-transparent hover:text-foreground data-[state=on]:bg-transparent data-[state=on]:text-foreground data-[state=on]:shadow-[inset_0_-2px_0_var(--primary)]"
                >
                  {option.label}
                  {counts[option.value] !== undefined ? <span className="font-mono text-micro text-subtle-foreground">{counts[option.value]}</span> : null}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>

            <div role="toolbar" aria-label="筛选告警" className="flex flex-wrap items-center gap-2 border-b border-divider px-4 py-2.5">
              <InputGroup className="h-8 min-w-0 flex-1">
                <InputGroupAddon><Search /></InputGroupAddon>
                <InputGroupInput
                  aria-label="搜索告警"
                  placeholder="告警、说明或设备"
                  value={searchDraft}
                  onChange={(event) => {
                    setSearchDraft(event.target.value);
                    commitQuery(event.target.value.trim());
                  }}
                />
              </InputGroup>
              <Faceted
                multiple
                value={severities}
                onValueChange={(value) => {
                  const next = (value ?? []).filter((item): item is AlarmSeverity => isOneOf(SEVERITY_ORDER, item));
                  setSearch({ severity: next.length > 0 ? next : undefined });
                }}
              >
                <FacetedTrigger asChild>
                  <Button variant="outline" className="border-dashed font-normal">
                    <FacetedBadgeList options={SEVERITY_ORDER.map((severity) => ({ label: SEVERITY_LABELS[severity], value: severity }))} placeholder="严重度" />
                  </Button>
                </FacetedTrigger>
                <FacetedContent className="w-44">
                  <FacetedList>
                    <FacetedEmpty>没有选项</FacetedEmpty>
                    <FacetedGroup>
                      {SEVERITY_ORDER.map((severity) => (
                        <FacetedItem key={severity} value={severity}>
                          <SeverityMark level={SEVERITY_LEVEL[severity]} label="" />
                          <span>{SEVERITY_LABELS[severity]}</span>
                        </FacetedItem>
                      ))}
                    </FacetedGroup>
                  </FacetedList>
                </FacetedContent>
              </Faceted>
              {search.device ? (
                <Button variant="outline" size="sm" aria-label={`清除设备筛选：${deviceNames.get(search.device) ?? '未登记设备'}`} onClick={() => setSearch({ device: undefined })}>
                  设备：{deviceNames.get(search.device) ?? '未登记设备'}
                  <X data-icon="inline-end" />
                </Button>
              ) : null}
              {filtered ? (
                <Button variant="ghost" size="sm" onClick={() => { setSearchDraft(''); setSearch({ severity: undefined, device: undefined, q: undefined }); }}>
                  清除筛选
                </Button>
              ) : null}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {list.isError ? (
                <p className="px-4 py-6 text-sm text-destructive-text">告警暂时读不到：{list.error.message}</p>
              ) : list.isPending || (readingMore && alarms.length === 0) ? (
                <div className="flex flex-col gap-2 p-4"><Skeleton className="h-14" /><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
              ) : alarms.length === 0 ? (
                <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
                  <span className="flex size-9 items-center justify-center rounded-xl bg-success-soft text-success-text"><CircleCheck className="size-[18px]" aria-hidden="true" /></span>
                  <p className="text-sm font-semibold">{filtered ? '没有符合条件的告警' : view === 'active' ? '当前没有活动告警' : '没有告警'}</p>
                  <p className="text-xs text-muted-foreground">
                    {filtered ? '调整筛选条件后再看' : windowed && windowed.length > 0 ? `近 ${days} 天触发 ${windowed.length} 条，已全部处理` : `近 ${days} 天没有触发告警`}
                  </p>
                </div>
              ) : (
                <ul aria-label="告警记录">
                  {groups.map((group) => (
                    <li key={group.label}>
                      <AlarmGroupHeader label={group.label} count={group.alarms.length} />
                      <ul>
                        {group.alarms.map((alarm) => (
                          <AlarmListRow
                            key={alarm.alarmId}
                            id={`alarm-${alarm.alarmId}`}
                            alarm={alarm}
                            selected={alarm.alarmId === selectedId}
                            onSelect={() => setSearch({ inspect: alarm.alarmId })}
                            when={formatRelative(alarm.firstOccurredAt, now)}
                            whenTitle={formatTime(alarm.firstOccurredAt, site.timezone)}
                            facts={<>
                              {alarm.deviceId ? deviceNames.get(alarm.deviceId) ?? '—' : '站点'}
                              {' · '}持续 {formatDuration(alarm.firstOccurredAt, alarm.clearedAt, now)}
                              {alarm.occurrenceCount > 1 ? ` · 发生 ${alarm.occurrenceCount} 次` : ''}
                              {' · '}{alarm.assigneeId ? personLabel(alarm.assigneeId, myId) : '未分配'}
                              {' · '}{alarm.condition === 'CLEARED' ? '已恢复' : alarm.acknowledgement ? '已确认' : '未确认'}
                              {alarm.condition === 'ACTIVE' && alarm.suppression ? ' · 已抑制' : ''}
                              {alarm.edgeProjection ? ` · ${edgeSourceLabel(alarm.edgeProjection)}` : ''}
                            </>}
                          />
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              )}
              {readingMore && alarms.length > 0 ? <p className="px-4 py-3 text-xs text-muted-foreground">正在读取全部记录以完成筛选…</p> : null}
              {list.isFetchNextPageError ? (
                <div className="flex flex-col items-center gap-2 p-3">
                  <p className="text-center text-xs text-destructive-text">加载更早告警失败</p>
                  <Button variant="outline" size="sm" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                    {list.isFetchingNextPage ? '正在重试…' : '重试加载'}
                  </Button>
                </div>
              ) : null}
              {list.hasNextPage && !readingMore && !list.isFetchNextPageError ? (
                <div className="flex flex-col items-center gap-2 p-3">
                  {reachedAutoPageCap ? (
                    <p className="text-center text-xs text-muted-foreground">已检索前 {loadedPages} 页，还有更早记录</p>
                  ) : null}
                  <Button variant="outline" size="sm" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                    {list.isFetchingNextPage ? '正在读取…' : '加载更早的告警'}
                  </Button>
                </div>
              ) : null}
            </div>

            <div className="hidden items-center gap-1.5 border-t border-divider px-4 py-2 text-micro text-subtle-foreground @xl/main:flex">
              <Kbd>J</Kbd><Kbd>K</Kbd> 上下切换
              <Kbd className="ml-2">A</Kbd> 确认
              <Kbd className="ml-2">C</Kbd> 创建工单
            </div>
          </div>

          <AlarmDetailPane
            alarmId={selected?.alarmId ?? search.inspect}
            empty={list.isSuccess && alarms.length === 0}
            deviceNames={deviceNames}
            creatingWorkOrder={creatingWorkOrder}
            onCreatingWorkOrderChange={setCreatingWorkOrder}
          />
        </Panel>
      )}
    />
  );
}
