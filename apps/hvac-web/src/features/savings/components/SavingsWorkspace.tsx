import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { Leaf, Plus, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { notifySuccess } from '@/lib/toast';
import { Panel } from '@/blocks/panel';
import { PageSkeleton } from '@/components/hvac/page-skeleton';
import { InfoTip } from '@/components/info-tip';
import { Button } from '@/components/ui/button';
import { PeriodTabs } from '@/components/ui/period-tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDecimal, formatTime } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { measureQuery, measuresQuery, savingsKeys, SavingsRequestError, summaryQuery } from '../query';
import { monthToDate, savedBetween, siteSavingsRate, sortMeasures, type Measure, type SavingsTotals } from '../savings-model';
import { usePlantMachines } from '../use-plant-machines';
import { MeasureCard } from './MeasureCard';
import { MeasureSheet } from './MeasureSheet';
import { RegisterMeasureDialog } from './RegisterMeasureDialog';
import { measureColors, money, OTHERS_COLOR, type MeasureColor } from './savings-presentation';

const siteRoute = getRouteApi('/_app/_site');
const pageRoute = getRouteApi('/_app/_site/energy-analysis/savings');

type View = 'current' | 'ended';

const shortDate = (value: string, timeZone: string) => formatTime(value, timeZone).slice(0, 5);

interface Share {
  readonly id: string;
  readonly name: string;
  readonly cost: number;
  readonly color: MeasureColor | undefined;
}

/**
 * The month at the top: what the Site saved, which measures it came from (one bar, each measure's share in its
 * colour), and what all measures have saved since the first one was counted.
 */
function MonthSummary({ totals, pending, failed, shares, lifetime, since }: {
  readonly totals: SavingsTotals | undefined;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly shares: readonly Share[];
  readonly lifetime: { readonly cost: number; readonly kwh: number } | null;
  readonly since: string | null;
}) {
  const counted = totals !== undefined && totals.days > 0;
  const rate = counted ? siteSavingsRate(totals) : null;
  const grey = shares.filter((share) => share.color === OTHERS_COLOR);
  const legend: Share[] = [...shares.filter((share) => share.color !== OTHERS_COLOR), ...(grey.length > 0
    ? [{ id: 'others', name: `其他 ${grey.length} 项`, cost: grey.reduce((sum, share) => sum + share.cost, 0), color: OTHERS_COLOR }] : [])];
  const shareTotal = legend.reduce((sum, share) => sum + Math.max(0, share.cost), 0);
  return (
    <Panel role="region" aria-label="本月节能成效" className="flex-row flex-wrap items-center gap-x-8 gap-y-4 px-5 py-4">
      <div className="flex min-w-40 flex-col gap-0.5">
        <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
          本月已省
          <InfoTip>节电量 = 没做措施时的预计用电（按当天实际供冷量调整）− 实际用电；电费按逐时分时电度电价，不含需量电费。每天 02:00 统计前一天</InfoTip>
        </span>
        {pending ? <Skeleton className="h-8 w-32" /> : (
          <span className="text-metric-lg font-semibold tabular-nums">{counted ? `¥${money(totals.avoidedCost)}` : '—'}</span>
        )}
        <span className="text-xs text-muted-foreground tabular-nums">
          {failed ? '节能统计暂时读不到' : pending ? ' ' : counted
            ? `节电 ${money(totals.avoidedKWh)} kWh · 节电率 ${rate === null ? '—' : `${formatDecimal(rate * 100, 1)}%`} · 已统计 ${totals.days} 天`
            : '本月还没有统计结果'}
        </span>
      </div>

      {counted && shareTotal > 0 ? (
        <div className="order-last flex min-w-0 basis-full flex-col gap-2 @4xl/main:order-none @4xl/main:basis-0 @4xl/main:flex-1">
          <span className="text-xs text-muted-foreground">按措施构成</span>
          <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full" role="img" aria-label={legend.map((share) => `${share.name} ¥${money(share.cost)}`).join('，')}>
            {legend.filter((share) => share.cost > 0).map((share) => (
              <span key={share.id} className={cn('h-full', share.color?.fill ?? 'bg-chart-5')} style={{ width: `${(share.cost / shareTotal) * 100}%` }} />
            ))}
          </div>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {legend.map((share) => (
              <li key={share.id} className="flex max-w-64 min-w-0 items-center gap-1.5">
                <span className={cn('size-2 shrink-0 rounded-full', share.color?.fill ?? 'bg-chart-5')} aria-hidden="true" />
                <span className="truncate" title={share.name}>{share.name}</span>
                <span className="shrink-0 tabular-nums">¥{money(share.cost)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="ml-auto flex flex-col gap-0.5 text-right">
        <span className="text-xs font-medium text-muted-foreground">累计节省</span>
        <span className="text-title font-semibold tabular-nums">{lifetime ? `¥${money(lifetime.cost)}` : '—'}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{lifetime ? `${money(lifetime.kwh)} kWh${since ? ` · ${since} 起` : ''}` : '还没有统计结果'}</span>
      </div>
    </Panel>
  );
}

/**
 * 节能项目 answers one question: what have the energy conservation measures saved, and is each of them being counted?
 * The month's money and where it came from sit on top; under it every measure is a card — what it saved and its trend,
 * what is wrong and the way to fix it when its baseline failed, what is expected when it is planned. Ended measures
 * wait behind their own tab. A card opens the measure in the side sheet.
 */
export function SavingsWorkspace() {
  const { site, principal } = siteRoute.useRouteContext();
  const search = pageRoute.useSearch();
  const navigate = useNavigate({ from: '/energy-analysis/savings' });
  const queryClient = useQueryClient();
  const [registering, setRegistering] = useState(false);
  const [view, setView] = useState<View>('current');
  const month = useMemo(() => monthToDate(new Date(), site.timezone), [site.timezone]);
  const measures = useQuery(measuresQuery(site.id));
  const summary = useQuery(summaryQuery(site.id, month.from, month.to));
  const { machines, names } = usePlantMachines();
  const canManage = principal.authorization.capabilities.includes('savings.manage');
  const inspect = (measureId: string | undefined) => void navigate({ search: (previous) => ({ ...previous, inspect: measureId }), replace: true });

  const list = useMemo(() => sortMeasures(measures.data ?? []), [measures.data]);
  const counted = useMemo(() => list.filter((measure) => measure.totals.days > 0), [list]);
  // Each counted measure is read once with its days: its trend line and what it saved this month come from them.
  const detailQueries = useQueries({ queries: counted.map((measure) => measureQuery(site.id, measure.id)) });
  const details = useMemo(() => new Map(detailQueries.flatMap((query) => (query.data ? [[query.data.id, query.data] as const] : []))), [detailQueries]);
  const colors = useMemo(() => measureColors(counted.map((measure) => measure.id)), [counted]);
  const monthCost = (measure: Measure): number | null => {
    const days = details.get(measure.id)?.days;
    if (!days) return null;
    const saved = savedBetween(days, month.from, month.to);
    return saved.days > 0 ? saved.cost : null;
  };
  const shares: Share[] = counted.flatMap((measure) => {
    const cost = monthCost(measure);
    return cost === null ? [] : [{ id: measure.id, name: measure.name, cost, color: colors.get(measure.id) }];
  });
  const lifetime = counted.length > 0
    ? counted.reduce((sum, measure) => ({ cost: sum.cost + measure.totals.avoidedCost, kwh: sum.kwh + measure.totals.avoidedKWh }), { cost: 0, kwh: 0 })
    : null;
  const since = counted.map((measure) => measure.implementedAt!).sort()[0];

  const current = list.filter((measure) => measure.status !== 'ENDED');
  const ended = list.filter((measure) => measure.status === 'ENDED');
  const shown = view === 'current' ? current : ended;
  const hasMeasures = measures.isSuccess && list.length > 0;

  const registerButton = (
    <Button onClick={() => setRegistering(true)}>
      <Plus data-icon="inline-start" />
      登记措施
    </Button>
  );

  const body = measures.isPending ? (
    <div className="flex flex-col gap-4">
      <Skeleton className="h-24 rounded-xl" />
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(320px,100%),1fr))] gap-4"><Skeleton className="h-52 rounded-xl" /><Skeleton className="h-52 rounded-xl" /></div>
    </div>
  ) : measures.isError ? (
    <Panel className="items-center gap-3 px-6 py-14 text-center text-sm text-muted-foreground">
      {measures.error instanceof SavingsRequestError ? measures.error.message : '节能统计服务暂时不可用'}
      <Button variant="outline" size="sm" onClick={() => void measures.refetch()}><RefreshCw data-icon="inline-start" aria-hidden="true" />重试</Button>
    </Panel>
  ) : list.length === 0 ? (
    <Panel aria-label="节能措施" className="items-center gap-2 px-6 py-16 text-center">
      <span className="flex size-9 items-center justify-center rounded-xl bg-success-soft text-success-text"><Leaf className="size-4.5" aria-hidden="true" /></span>
      <p className="text-sm font-semibold">还没有节能措施</p>
      <p className="max-w-md text-xs text-muted-foreground">登记一项措施，例如提高冷冻水供水温度。确认实施后，系统用实施前 14 天的数据算出对比基线，每天统计节电量与电费。</p>
      {canManage ? <div className="mt-2">{registerButton}</div> : null}
    </Panel>
  ) : (
    <div className="flex flex-col gap-4">
      <MonthSummary
        totals={summary.data?.totals}
        pending={summary.isPending}
        failed={summary.isError}
        shares={shares}
        lifetime={lifetime}
        since={since ? shortDate(since, site.timezone) : null}
      />
      {shown.length === 0 ? (
        <Panel className="items-center px-6 py-10 text-sm text-muted-foreground">{view === 'current' ? '没有正在统计或计划中的措施' : '没有已结束的措施'}</Panel>
      ) : (
        <div role="list" aria-label="节能措施" className="grid grid-cols-[repeat(auto-fill,minmax(min(320px,100%),1fr))] gap-4">
          {shown.map((measure) => (
            <div role="listitem" key={measure.id} className="flex min-w-0 *:flex-1">
              <MeasureCard
                measure={measure}
                detail={details.get(measure.id)}
                monthCost={monthCost(measure)}
                color={colors.get(measure.id)}
                timeZone={site.timezone}
                names={names}
                canManage={canManage}
                onInspect={() => inspect(measure.id)}
              />
            </div>
          ))}
        </div>
      )}
      {view === 'current' && ended.length > 0 ? (
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          另有 {ended.length} 项已结束，累计节省 ¥{money(ended.reduce((sum, measure) => sum + measure.totals.avoidedCost, 0))}
          <Button variant="link" size="sm" className="h-auto px-1 text-xs" onClick={() => setView('ended')}>查看</Button>
        </p>
      ) : null}
    </div>
  );

  return (
    <>
      <PageSkeleton
        header={{
          title: '节能项目',
          description: hasMeasures ? `${site.displayName} · 本月 · ${Number(month.from.slice(5, 7))} 月 1 日至 ${Number(month.to.slice(8, 10))} 日` : site.displayName,
          actions: (
            <>
              {hasMeasures ? (
                <PeriodTabs
                  aria-label="措施状态"
                  value={view}
                  onValueChange={setView}
                  options={[{ value: 'current', label: `进行中 ${current.length}` }, { value: 'ended', label: `已结束 ${ended.length}` }]}
                />
              ) : null}
              {canManage ? registerButton : null}
            </>
          ),
        }}
        main={body}
      />
      <RegisterMeasureDialog
        open={registering}
        machines={machines}
        onOpenChange={setRegistering}
        onRegistered={(measure) => {
          notifySuccess('措施已登记');
          void queryClient.invalidateQueries({ queryKey: savingsKeys.all(site.id) });
          setView('current');
          inspect(measure.id);
        }}
      />
      <MeasureSheet measureId={search.inspect} names={names} canManage={canManage} onClose={() => inspect(undefined)} />
    </>
  );
}
