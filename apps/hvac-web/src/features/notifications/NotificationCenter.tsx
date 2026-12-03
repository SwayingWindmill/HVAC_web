import { useCallback, useMemo, useState } from 'react';
import { getRouteApi, Link } from '@tanstack/react-router';
import { AlertCircle, BellOff, ChevronRight, CircleCheck, RefreshCw } from 'lucide-react';
import { PageHeader, PageMeta } from '@/blocks/page-header';
import { Panel } from '@/blocks/panel';
import { StateCard } from '@/blocks/state/state-card';
import { Main } from '@/components/layout/Main';
import { SeverityMark } from '@/components/severity-mark';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useSiteAssetModel } from '@/api/site-asset-model';
import { useDeviceNames } from '@/features/assets/use-device-names';
import type { Command } from '@/features/control/command-api';
import { commandSummary } from '@/features/control/command-presentation';
import { commandLabels, controlTargets } from '@/features/control/control-model';
import { useNow } from '@/hooks/use-now';
import { formatCompactTime, getDateTimeFormatter } from '@/lib/operator-format';
import { isOneOf } from '@/lib/typed';
import { cn } from '@/lib/utils';
import {
  filterNotifications,
  groupByDay,
  isUnread,
  SOURCE_ACTION,
  SOURCE_LABEL,
  type NotificationItem,
  type NotificationSource,
  type NotificationView,
} from './notification-model';
import { useNotifications } from './use-notifications';

const siteRoute = getRouteApi('/_app/_site');
const pageRoute = getRouteApi('/_app/_site/notifications');

const VIEWS = ['unread', 'mine', 'all'] as const satisfies readonly NotificationView[];
const VIEW_LABEL: Readonly<Record<NotificationView, string>> = { unread: '未读', mine: '分配给当前账号', all: '全部' };
const SOURCES = ['alarm', 'work', 'command'] as const satisfies readonly NotificationSource[];
const PAGE_SIZE = 50;

/**
 * 通知 answers: what changed since the operator last looked. One feed of events from 告警, 工单 and
 * 运行控制, newest first; each item opens on the page that owns it and becomes read. Nothing is handled here.
 */
export function NotificationCenter() {
  const { site } = siteRoute.useRouteContext();
  const search = pageRoute.useSearch();
  const navigate = pageRoute.useNavigate();
  const now = useNow(30_000);
  const deviceNames = useDeviceNames(site.id);
  const assetModel = useSiteAssetModel(site.id, { staleTime: 5 * 60_000 });
  const labels = useMemo(() => (assetModel.data ? commandLabels(controlTargets(assetModel.data, new Date())) : new Map()), [assetModel.data]);
  const deviceName = useCallback((deviceId: string) => deviceNames.get(deviceId) ?? '未登记设备', [deviceNames]);
  const commandTitle = useCallback((command: Command) => commandSummary(command, labels), [labels]);
  const feed = useNotifications(site.id, { deviceName, commandTitle });

  const view = search.view ?? 'unread';
  const source = search.source;
  const [limit, setLimit] = useState(PAGE_SIZE);
  const inView = filterNotifications(feed.items, view, feed.readState).filter((item) => !source || item.source === source);
  const shown = inView.slice(0, limit);
  const dayOf = useMemo(() => {
    const format = getDateTimeFormatter('zh-CN', { timeZone: site.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
    return (ms: number) => format.format(new Date(ms));
  }, [site.timezone]);
  const groups = groupByDay(shown, now, dayOf);
  const mineCount = feed.items.filter((item) => item.mine).length;
  const setSearch = (patch: { view?: NotificationView; source?: NotificationSource }) => {
    setLimit(PAGE_SIZE);
    void navigate({ search: { view: patch.view === 'unread' ? undefined : patch.view, source: patch.source }, replace: true });
  };
  const seenUntil = feed.readState.seenUntil;

  return (
    <Main>
      <PageHeader
        title="通知"
        description={site.displayName}
        meta={feed.pending ? undefined : (
          <PageMeta dot="idle">{feed.unread > 0 ? `${feed.unread} 条未读` : '全部已读'}</PageMeta>
        )}
        actions={(
          <>
            <Button variant="outline" size="sm" onClick={feed.refresh} disabled={feed.fetching}>
              <RefreshCw data-icon="inline-start" className={feed.fetching ? 'motion-safe:animate-spin' : undefined} />
              刷新
            </Button>
            <Button variant="outline" size="sm" onClick={feed.markAllRead} disabled={feed.pending || feed.unread === 0}>
              <CircleCheck data-icon="inline-start" />
              全部标为已读
            </Button>
          </>
        )}
      />

      <Panel role="region" aria-label="通知列表">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-divider px-3 py-2.5">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={1}
            value={view}
            onValueChange={(value) => { if (isOneOf(VIEWS, value)) setSearch({ view: value, source }); }}
            aria-label="通知范围"
            className="flex-wrap"
          >
            {VIEWS.map((key) => {
              const count = key === 'unread' ? feed.unread : key === 'mine' ? mineCount : undefined;
              return (
                <ToggleGroupItem key={key} value={key} className="gap-1.5 rounded-full px-3 data-[state=on]:border-primary data-[state=on]:bg-primary-soft data-[state=on]:text-primary">
                  {VIEW_LABEL[key]}
                  {count !== undefined && !feed.pending ? <span className="font-mono text-micro text-muted-foreground tabular-nums">{count}</span> : null}
                </ToggleGroupItem>
              );
            })}
          </ToggleGroup>
          <ToggleGroup
            type="single"
            size="sm"
            value={source ?? 'any'}
            onValueChange={(value) => { if (value) setSearch({ view, source: isOneOf(SOURCES, value) ? value : undefined }); }}
            aria-label="通知来源"
            className="ml-auto"
          >
            <ToggleGroupItem value="any" className="px-2.5 text-muted-foreground data-[state=on]:text-foreground">全部来源</ToggleGroupItem>
            {SOURCES.map((key) => (
              <ToggleGroupItem key={key} value={key} className="px-2.5 text-muted-foreground data-[state=on]:text-foreground">{SOURCE_LABEL[key]}</ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>

        {feed.failed.length > 0 ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-divider bg-warning-soft px-4 py-2 text-xs text-warning-text">
            <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0">暂时无法读取{feed.failed.join('、')}，以下列表不完整</span>
            <Button variant="outline" size="xs" onClick={feed.refresh}>重试</Button>
          </div>
        ) : null}

        {feed.pending ? (
          <div className="flex flex-col gap-2 p-4" aria-label="正在读取通知"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
        ) : shown.length === 0 ? (
          <EmptyFeed view={view} hasSource={source !== undefined} seenUntil={seenUntil} timeZone={site.timezone} now={now} onShowAll={() => setSearch({ view: 'all', source })} />
        ) : (
          <div>
            {groups.map((group) => (
              <section key={group.label} aria-label={group.label}>
                <h2 className="border-b border-divider bg-muted px-4 py-1.5 text-xs font-medium text-muted-foreground">{group.label}</h2>
                <ul>
                  {group.items.map((item) => (
                    <NotificationRow
                      key={item.key}
                      siteId={site.id}
                      item={item}
                      unread={isUnread(item, feed.readState)}
                      when={formatCompactTime(item.at, site.timezone, now)}
                      onOpen={() => feed.markRead(item.key)}
                    />
                  ))}
                </ul>
              </section>
            ))}
            {inView.length > shown.length ? (
              <div className="flex items-center gap-3 border-t border-divider px-4 py-3 text-xs text-muted-foreground">
                <span>已显示 {shown.length} / {inView.length} 条</span>
                <Button variant="outline" size="xs" onClick={() => setLimit((current) => current + PAGE_SIZE)}>再显示 {Math.min(PAGE_SIZE, inView.length - shown.length)} 条</Button>
              </div>
            ) : null}
          </div>
        )}

        <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-divider px-4 py-2.5 text-xs text-muted-foreground">
          <span>{feed.truncated ? '正在发生的告警过多，这里只列出一部分。' : ''}更早的记录在各自页面：</span>
          <Link to="/operations/alarms" search={{ site: site.id, view: 'all' }} className="text-primary hover:underline">告警历史</Link>
          <Link to="/operations/work-center" search={{ site: site.id, view: 'all' }} className="text-primary hover:underline">工单列表</Link>
          <Link to="/operations/control" search={{ site: site.id }} className="text-primary hover:underline">指令记录</Link>
        </footer>
      </Panel>
    </Main>
  );
}

function NotificationRow({ siteId, item, unread, when, onOpen }: {
  readonly siteId: string;
  readonly item: NotificationItem;
  readonly unread: boolean;
  readonly when: string;
  readonly onOpen: () => void;
}) {
  return (
    <li className="border-b border-divider last:border-b-0">
      <Link
        to={item.to}
        search={{ site: siteId, inspect: item.inspect }}
        onClick={onOpen}
        aria-label={`${unread ? '未读，' : ''}${SOURCE_LABEL[item.source]}：${item.title}，${when} ${item.event}`}
        className="group grid grid-cols-[8px_10px_minmax(0,1fr)_auto] items-start gap-x-3 px-4 py-2.5 outline-none transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring-soft focus-visible:ring-inset"
      >
        <span className={cn('mt-[7px] size-1.5 rounded-full', unread ? 'bg-primary' : 'bg-transparent')} aria-hidden="true" />
        <SeverityMark level={item.level} className="mt-[5px]" />
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-1.5">
            {item.mine ? <span className="shrink-0 rounded-sm bg-primary-soft px-1 text-micro font-medium text-primary">分配给当前账号</span> : null}
            <span className="shrink-0 rounded-sm border px-1 text-micro text-muted-foreground">{SOURCE_LABEL[item.source]}</span>
            <span className={cn('min-w-0 truncate text-sm', unread ? 'font-semibold text-foreground' : 'text-muted-foreground')} title={item.title}>{item.title}</span>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            <span className="tabular-nums">{when}</span> {item.event}
            {item.facts.filter(Boolean).map((fact) => ` · ${fact}`).join('')}
          </p>
        </div>
        <span className="mt-0.5 inline-flex items-center gap-0.5 text-xs font-medium whitespace-nowrap text-primary opacity-70 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          {SOURCE_ACTION[item.source]}
          <ChevronRight className="size-3.5" aria-hidden="true" />
        </span>
      </Link>
    </li>
  );
}

function EmptyFeed({ view, hasSource, seenUntil, timeZone, now, onShowAll }: {
  readonly view: NotificationView;
  readonly hasSource: boolean;
  readonly seenUntil: string | null;
  readonly timeZone: string;
  readonly now: number;
  readonly onShowAll: () => void;
}) {
  if (view === 'unread') {
    return (
      <StateCard icon={CircleCheck} tone="success" title="没有未读通知" description={seenUntil ? `${formatCompactTime(seenUntil, timeZone, now)} 之后没有新的告警、工单或指令变化` : undefined}>
        <Button variant="outline" size="sm" onClick={onShowAll}>查看全部通知</Button>
      </StateCard>
    );
  }
  return (
    <StateCard
      icon={BellOff}
      title={view === 'mine' ? '没有分配给当前账号的告警或工单' : hasSource ? '这个来源最近没有通知' : '最近没有通知'}
      description="告警的出现与恢复、工单变化、待审批或未生效的指令会列在这里"
    />
  );
}
