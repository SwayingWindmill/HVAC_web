import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { Gauge, RefreshCw } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { PageMeta } from '@/blocks/page-header';
import { Panel, PanelHeader, PanelLink } from '@/blocks/panel';
import { PageSkeleton, type BigNumber } from '@/components/hvac/page-skeleton';
import { InfoTip } from '@/components/info-tip';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { siteAssetModelQuery } from '@/api/site-asset-model';
import { siteTariffQuery } from '@/api/site-tariff';
import { periodWindow, previousWindow, siteDayKey } from '@/features/energy-analysis/consumption/model';
import { PERIOD_LABEL, periodAt } from '@/features/tariff/tariff-model';
import { useNow } from '@/hooks/use-now';
import { formatDecimal, formatTime } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { demandSummary } from '../demand-model';
import { forecastBetween, forecastPeak } from '../forecast-model';
import { billsDemand, demandOutlook, expensiveSpans, loadCurveRows, loadDays, nearestQuarter, NEAR_PEAK_SHARE, outlookHours, type OutlookHour } from '../load-model';
import { plantPowerPoint, siteLoadForecastQuery, useDemandChunks } from '../query';
import { DailyPeaks, type DailyPeakBar } from './DailyPeaks';
import { LoadCurve } from './LoadCurve';
import { NearPeakHours } from './NearPeakHours';

// The plant's electrical load answers one question: will the rest of today or tomorrow set a new
// highest for the month, and if so when and by how much. Load is the quarter-hour average power of
// the HVAC total meter, the figure a demand charge is billed on. Quiet on ordinary days; the one
// warm mark is the hour forecast above the line.

const siteRoute = getRouteApi('/_app/_site');
/** At most this many close hours are listed; the hour that would set a new highest is always among them. */
const NEAR_ROWS = 6;

function nearestRows(near: readonly OutlookHour[], over: OutlookHour | null): readonly OutlookHour[] {
  const top = near.slice(0, NEAR_ROWS);
  return over && !top.includes(over) ? [...top.slice(0, NEAR_ROWS - 1), over] : top;
}
const DAY_LABEL = { today: '今天', tomorrow: '明天' } as const;

/** How far the running quarter-hour has got, one segment per minute. */
function QuarterProgress({ start, now }: { readonly start: string; readonly now: number }) {
  const elapsed = Math.max(0, Math.min(15, Math.floor((now - Date.parse(start)) / 60_000)));
  return (
    <span className="mb-1 flex gap-[2px]" aria-hidden="true">
      {Array.from({ length: 15 }, (_, index) => <span key={index} className={cn('h-1 flex-1 rounded-full', index < elapsed ? 'bg-primary' : 'bg-muted')} />)}
    </span>
  );
}

function Message({ icon, title, children }: { readonly icon?: ReactNode; readonly title: string; readonly children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
      {icon ? <span className="flex size-9 items-center justify-center rounded-xl bg-muted text-muted-foreground">{icon}</span> : null}
      <p className="text-sm font-semibold">{title}</p>
      {children ? <p className="text-xs text-muted-foreground">{children}</p> : null}
    </div>
  );
}

export function LoadWorkspace() {
  const { site, principal } = siteRoute.useRouteContext();
  const queryClient = useQueryClient();
  const now = useNow(60_000);
  const timeZone = site.timezone;

  const registry = useQuery(siteAssetModelQuery(site.id));
  const point = useMemo(() => (registry.data ? plantPowerPoint(registry.data) : null), [registry.data]);
  const nowDate = useMemo(() => new Date(now), [now]);
  const demandFrom = useMemo(
    () => new Date(Math.min(periodWindow('month', nowDate, timeZone).from.getTime(), previousWindow('today', nowDate, timeZone).from.getTime())),
    [nowDate, timeZone],
  );
  const demand = useDemandChunks({
    siteId: site.id,
    timezone: timeZone,
    csrfToken: principal.session.csrfToken,
    point,
    from: demandFrom,
    to: nowDate,
    now: nowDate,
    refetchIntervalMs: 60_000,
  });
  const forecast = useQuery(siteLoadForecastQuery(site.id));
  const tariff = useQuery(siteTariffQuery(site.id));
  // Null when the Site has no Tariff: no price periods, no demand charge.
  const prices = tariff.data ?? undefined;
  const demandBilled = billsDemand(prices);

  const days = useMemo(() => loadDays(nowDate, timeZone), [nowDate, timeZone]);
  const quarters = useMemo(() => demand.data ?? [], [demand.data]);
  const summary = useMemo(() => (demand.data ? demandSummary(demand.data, nowDate, timeZone) : null), [demand.data, nowDate, timeZone]);
  // Forecast points start at the forecast origin, off the quarter-hour; the page reads each at the nearest one.
  const ahead = useMemo(
    () => (forecast.data ? forecastBetween(forecast.data, days.today, days.end).map((item) => ({ ...item, at: new Date(nearestQuarter(item.at)).toISOString() })) : []),
    [forecast.data, days],
  );
  const tomorrowPeak = useMemo(() => forecastPeak(ahead.filter((item) => Date.parse(item.at) >= days.tomorrow)), [ahead, days]);
  const rows = useMemo(() => loadCurveRows(quarters, ahead, days), [quarters, ahead, days]);
  const spans = useMemo(() => (prices ? expensiveSpans(prices, days, timeZone) : []), [prices, days, timeZone]);
  const hours = useMemo(() => outlookHours(ahead, quarters, days, prices, timeZone), [ahead, quarters, days, prices, timeZone]);
  const monthPeak = summary?.month ?? null;
  const outlook = useMemo(() => (monthPeak ? demandOutlook(hours, monthPeak.demandKW, demandBilled) : null), [hours, monthPeak, demandBilled]);
  const bars = useMemo((): DailyPeakBar[] => {
    const todayKey = siteDayKey(nowDate, timeZone);
    const metered = (summary?.dailyPeaks ?? []).map((day): DailyPeakBar => ({
      day: day.day.slice(5).replace('-', '/'),
      peak: day.peak?.demandKW ?? null,
      kind: day.peak && monthPeak && day.peak.at === monthPeak.at ? 'monthMax' : day.day === todayKey ? 'today' : 'day',
    }));
    const sameMonth = siteDayKey(new Date(days.tomorrow), timeZone).slice(0, 7) === todayKey.slice(0, 7);
    return metered.length && tomorrowPeak && sameMonth ? [...metered, { day: '明天', peak: tomorrowPeak.loadKW, kind: 'forecast' }] : metered;
  }, [summary, monthPeak, tomorrowPeak, days, nowDate, timeZone]);

  const clock = (at: string) => formatTime(at, timeZone).slice(-5);
  const forecastState = forecast.isPending ? '正在读取预测'
    : forecast.isError ? '预测暂时无法读取'
      : forecast.data === null || ahead.length === 0 ? '还没有负荷预测' : null;
  const scheduleLink = (hour: OutlookHour) => (
    <PanelLink to="/operations/schedules" search={{ site: site.id, date: siteDayKey(new Date(hour.at), timeZone) }}>前往运行计划</PanelLink>
  );
  const billedNote = (hour: OutlookHour) => (hour.billed && hour.period ? `，${PERIOD_LABEL[hour.period]}时段按需量计费` : '');

  const header = {
    title: '用电负荷',
    description: `${site.displayName} · 空调总电表的 15 分钟平均功率与负荷预测`,
    meta: forecast.data ? (
      <PageMeta dot={forecast.data.quality === 'VALID' ? 'live' : 'warning'}>
        {forecast.data.quality === 'VALID' ? '预测按近 7 天同时段' : '预测历史不足，暂按最近读数延续'}
      </PageMeta>
    ) : undefined,
    actions: (
      <>
        {forecast.data ? (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            预测更新于 <span className="font-mono">{clock(forecast.data.origin)}</span>
            <InfoTip>每小时第 7 分钟自动更新；负荷读数每分钟刷新</InfoTip>
          </span>
        ) : null}
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            void queryClient.invalidateQueries({ queryKey: ['forecast', site.id] });
            void queryClient.invalidateQueries({ queryKey: ['demand-chunk', site.id] });
          }}
        >
          <RefreshCw data-icon="inline-start" />
          刷新
        </Button>
      </>
    ),
  };

  if (registry.isPending || tariff.isPending || (point !== null && demand.isPending)) {
    return (
      <PageSkeleton
        header={header}
        main={(
          <div className="flex flex-col gap-4" aria-busy="true" aria-label="正在读取负荷">
            <Skeleton className="h-[86px] rounded-xl" />
            <Skeleton className="h-[392px] rounded-xl" />
          </div>
        )}
      />
    );
  }
  if (point === null) {
    return (
      <PageSkeleton
        header={header}
        main={(
          <Panel aria-label="负荷概况">
            <Message icon={<Gauge className="size-[18px]" aria-hidden="true" />} title="没有登记空调总电表">
              负荷按空调总电表的有功功率计算；登记该电表并接入数据后在此显示
            </Message>
          </Panel>
        )}
      />
    );
  }
  if (demand.isError || !summary) {
    return (
      <PageSkeleton
        header={header}
        main={(
          <Panel aria-label="负荷概况">
            <div className="flex flex-col items-start gap-2 px-5 py-8">
              <p className="text-sm font-semibold">负荷数据暂时无法读取</p>
              <Button variant="outline" size="sm" onClick={() => void demand.refetch()}>重试</Button>
            </div>
          </Panel>
        )}
      />
    );
  }

  const over = outlook?.over ?? null;
  const status = !monthPeak || forecastState !== null || !outlook ? undefined
    : over ? {
      tone: 'minor' as const,
      text: `${DAY_LABEL[over.day]} ${over.span} 预计 ${formatDecimal(over.loadKW, 1)} kW，超过本月最高 ${formatDecimal(over.loadKW - monthPeak.demandKW, 1)} kW${billedNote(over)}`,
      action: scheduleLink(over),
    } : {
      tone: 'normal' as const,
      text: `今天剩余和明天的预测都低于本月最高 ${formatDecimal(monthPeak.demandKW, 1)} kW`
        + (outlook.highest ? `，最接近的是${DAY_LABEL[outlook.highest.day]} ${outlook.highest.span}，低 ${formatDecimal(monthPeak.demandKW - outlook.highest.loadKW, 1)} kW` : ''),
    };

  const current = summary.current;
  const tomorrowOver = tomorrowPeak && monthPeak ? tomorrowPeak.loadKW - monthPeak.demandKW : null;
  const tomorrowPeakPeriod = tomorrowPeak && prices ? periodAt(prices, new Date(tomorrowPeak.at), timeZone) : null;
  // Warm only where a new highest would count: in a billed period, or anywhere when demand is not billed.
  const tomorrowRaises = tomorrowOver !== null && tomorrowOver > 0 && (!demandBilled || (tomorrowPeakPeriod?.demandRatePerKW ?? 0) > 0);
  const nearShown = outlook ? nearestRows(outlook.near, outlook.over) : [];
  const monthPeakPeriod = monthPeak && prices ? periodAt(prices, new Date(monthPeak.at), timeZone) : null;
  const metrics: BigNumber[] = [
    {
      key: 'current',
      label: '当前负荷',
      value: current ? formatDecimal(current.demandKW, 1) : null,
      unit: 'kW',
      missingReason: '还没有功率数据',
      compare: current ? (
        <>
          {!current.complete ? <QuarterProgress start={current.start} now={now} /> : null}
          {`${clock(current.start)}–${clock(new Date(Date.parse(current.start) + 15 * 60_000).toISOString())}${current.complete ? '' : ' 统计中'}`}
        </>
      ) : undefined,
    },
    {
      key: 'today',
      label: '今日最高',
      value: summary.today ? formatDecimal(summary.today.demandKW, 1) : null,
      unit: 'kW',
      missingReason: '今日统计未满 15 分钟',
      compare: summary.today
        ? `${clock(summary.today.at)}${summary.todayLoadFactor !== null ? ` · 负荷率 ${formatDecimal(summary.todayLoadFactor * 100, 0)}%` : ''}`
        : undefined,
    },
    {
      key: 'month',
      label: '本月最高',
      value: monthPeak ? formatDecimal(monthPeak.demandKW, 1) : null,
      unit: 'kW',
      missingReason: '本月统计未满 15 分钟',
      compare: monthPeak
        ? `${formatTime(monthPeak.at, timeZone)}${monthPeakPeriod ? ` · ${PERIOD_LABEL[monthPeakPeriod.periodCode]}时段` : ''}`
        : undefined,
    },
    {
      key: 'tomorrow',
      label: '明天最高（预测）',
      value: tomorrowPeak ? formatDecimal(tomorrowPeak.loadKW, 1) : null,
      unit: 'kW',
      missingReason: forecastState ?? '预测尚未覆盖明天',
      ...(tomorrowRaises ? { severity: 'minor' as const } : {}),
      compare: tomorrowPeak
        ? `${clock(tomorrowPeak.at)}${tomorrowPeakPeriod ? ` · ${PERIOD_LABEL[tomorrowPeakPeriod.periodCode]}时段` : ''}${tomorrowOver !== null ? ` · ${tomorrowOver > 0 ? '高于' : '低于'}本月最高 ${formatDecimal(Math.abs(tomorrowOver), 1)} kW` : ''}`
        : undefined,
    },
  ];

  return (
    <PageSkeleton
      header={header}
      {...(status ? { status } : {})}
      metrics={metrics}
      main={(
        <Panel aria-label="负荷概况">
          <LoadCurve
            rows={rows}
            days={days}
            now={now}
            monthPeakKW={monthPeak?.demandKW ?? null}
            over={over ? { at: Date.parse(over.at), loadKW: over.loadKW } : null}
            spans={spans}
            timeZone={timeZone}
            forecastNote={forecastState}
          />
        </Panel>
      )}
      breakdown={monthPeak && outlook && forecastState === null ? (
        <Panel aria-label="接近本月最高的时段">
          <PanelHeader
            title="接近本月最高的时段"
            caption={`预测达到本月最高的 ${formatDecimal(NEAR_PEAK_SHARE * 100, 0)}%（${formatDecimal(monthPeak.demandKW * NEAR_PEAK_SHARE, 0)} kW）的小时 · ${outlook.near.length > nearShown.length ? `共 ${outlook.near.length} 小时，列出最高的 ${nearShown.length} 小时` : `${hours.length} 小时预测中有 ${outlook.near.length} 小时`}`}
            wrap
          />
          {outlook.near.length === 0 ? (
            <p className="px-5 py-8 text-center text-sm text-muted-foreground">今天剩余和明天没有接近本月最高的时段</p>
          ) : (
            <NearPeakHours hours={nearShown} monthPeakKW={monthPeak.demandKW} over={over} action={over ? scheduleLink(over) : null} />
          )}
        </Panel>
      ) : undefined}
      detail={(
        <Panel aria-label="本月每日最高">
          <PanelHeader
            title="本月每日最高"
            caption={monthPeak ? `本月最高 ${formatDecimal(monthPeak.demandKW, 1)} kW · 出现在 ${formatTime(monthPeak.at, timeZone)}` : undefined}
          />
          <DailyPeaks bars={bars} monthPeakKW={monthPeak?.demandKW ?? null} />
        </Panel>
      )}
    />
  );
}
