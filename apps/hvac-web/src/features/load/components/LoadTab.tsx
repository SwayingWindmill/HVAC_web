import { Gauge } from 'lucide-react';
import type { ReactNode } from 'react';
import { Panel, PanelHeader, PanelLink } from '@/blocks/panel';
import type { MetricTab } from '@/components/metric-tabs-chart-card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { siteDayKey } from '@/features/energy-analysis/consumption/model';
import { PERIOD_LABEL, periodAt } from '@/features/tariff/tariff-model';
import { formatDecimal, formatTime } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { NEAR_PEAK_SHARE, type OutlookHour } from '../load-model';
import type { LoadReading, LoadState } from '../use-load-outlook';
import { DailyPeaks } from './DailyPeaks';
import { DemandShavingCard } from './DemandShavingCard';
import { LoadCurve } from './LoadCurve';
import { NearPeakHours } from './NearPeakHours';

// 能耗分析's 用电负荷 tab answers one question: will the rest of today or tomorrow set a new highest for the
// month, and if so when and by how much. Quiet on ordinary days; the one warm mark is the hour forecast above the line.

/** At most this many close hours are listed; the hour that would set a new highest is always among them. */
const NEAR_ROWS = 6;
const DAY_LABEL = { today: '今天', tomorrow: '明天' } as const;

function nearestRows(near: readonly OutlookHour[], over: OutlookHour | null): readonly OutlookHour[] {
  const top = near.slice(0, NEAR_ROWS);
  return over && !top.includes(over) ? [...top.slice(0, NEAR_ROWS - 1), over] : top;
}

const clockOf = (at: string, timeZone: string) => formatTime(at, timeZone).slice(-5);
const billedNote = (hour: OutlookHour) => (hour.billed && hour.period ? `，${PERIOD_LABEL[hour.period]}时段按需量计费` : '');

function ScheduleLink({ hour, siteId, timeZone }: { readonly hour: OutlookHour; readonly siteId: string; readonly timeZone: string }) {
  return <PanelLink to="/operations/schedules" search={{ site: siteId, date: siteDayKey(new Date(hour.at), timeZone) }}>前往运行计划</PanelLink>;
}

/** How far the running quarter-hour has got, one segment per minute. */
function QuarterProgress({ start, now }: { readonly start: string; readonly now: number }) {
  const elapsed = Math.max(0, Math.min(15, Math.floor((now - Date.parse(start)) / 60_000)));
  return (
    <span className="mb-1 flex gap-0.5" aria-hidden="true">
      {Array.from({ length: 15 }, (_, index) => <span key={index} className={cn('h-1 flex-1 rounded-full', index < elapsed ? 'bg-primary' : 'bg-muted')} />)}
    </span>
  );
}

/** The page's status row while the tab is open: the hour that would pass the effective ceiling (or month's highest). */
export function loadStatus(load: LoadState, siteId: string) {
  if (load.state !== 'ready' || !load.monthPeak || load.forecastState !== null || !load.outlook) return undefined;
  const { monthPeak, effectiveCeilingKW, outlook, timeZone } = load;
  const ceilingKW = effectiveCeilingKW ?? monthPeak.demandKW;
  const lineLabel = effectiveCeilingKW !== undefined ? '需量控制上限' : '本月最高';
  const over = outlook.over;
  return over ? {
    tone: 'minor' as const,
    text: `${DAY_LABEL[over.day]} ${over.span} 预计 ${formatDecimal(over.loadKW, 1)} kW，超过${lineLabel} ${formatDecimal(over.loadKW - ceilingKW, 1)} kW${billedNote(over)}`,
    action: <ScheduleLink hour={over} siteId={siteId} timeZone={timeZone} />,
  } : {
    tone: 'normal' as const,
    text: `今天剩余和明天的预测都低于${lineLabel} ${formatDecimal(ceilingKW, 1)} kW`
      + (outlook.highest ? `，最接近的是${DAY_LABEL[outlook.highest.day]} ${outlook.highest.span}，低 ${formatDecimal(ceilingKW - outlook.highest.loadKW, 1)} kW` : ''),
  };
}

const TAB_NOTE: Readonly<Record<Exclude<LoadState['state'], 'ready'>, string>> = {
  pending: '正在读取负荷',
  noMeter: '没有登记空调总电表',
  error: '负荷数据暂时无法读取',
};

/** The 用电负荷 tab: current load as its figure, today, this month and tomorrow's highest above the curve. */
export function loadMetricTab(load: LoadState): MetricTab<'load'> {
  const current = load.state === 'ready' ? load.summary.current : null;
  return {
    key: 'load',
    label: '用电负荷',
    info: '空调总电表 15 分钟平均功率，电价里叫需量；每分钟刷新，预测每小时第 7 分钟更新',
    value: current ? formatDecimal(current.demandKW, 1) : null,
    unit: 'kW',
    fractionDigits: 1,
    delta: null,
    caption: load.state !== 'ready' ? TAB_NOTE[load.state]
      : current ? (
        <>
          {!current.complete ? <QuarterProgress start={current.start} now={load.now} /> : null}
          {`当前 ${clockOf(current.start, load.timeZone)}–${clockOf(new Date(Date.parse(current.start) + 15 * 60_000).toISOString(), load.timeZone)}${current.complete ? '' : ' 统计中'}`}
        </>
      ) : '还没有功率数据',
    panel: <LoadPanel load={load} />,
  };
}

function Fact({ label, value, missing, note, warm = false }: {
  readonly label: string;
  readonly value: number | null;
  readonly missing: string;
  readonly note: string | null;
  readonly warm?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className={cn('text-metric-md tabular-nums', warm && 'text-warning-text')}>
        {value === null ? '—' : formatDecimal(value, 1)}
        {value !== null ? <span className="ml-1 text-xs font-medium text-subtle-foreground">kW</span> : null}
      </dd>
      <dd className="truncate text-xs text-muted-foreground tabular-nums">{value === null ? missing : note}</dd>
    </div>
  );
}

function LoadPanel({ load }: { readonly load: LoadState }) {
  if (load.state === 'pending') return <Skeleton className="h-96 rounded-lg" aria-busy="true" aria-label="正在读取负荷" />;
  if (load.state === 'noMeter') {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
        <span className="flex size-9 items-center justify-center rounded-xl bg-muted text-muted-foreground"><Gauge className="size-4.5" aria-hidden="true" /></span>
        <p className="text-sm font-semibold">没有登记空调总电表</p>
        <p className="text-xs text-muted-foreground">负荷按空调总电表的有功功率计算；登记该电表并接入数据后在此显示</p>
      </div>
    );
  }
  if (load.state === 'error') {
    return (
      <div className="flex flex-col items-start gap-2 py-8">
        <p className="text-sm font-semibold">负荷数据暂时无法读取</p>
        <Button variant="outline" size="sm" onClick={load.retry}>重试</Button>
      </div>
    );
  }
  return <ReadyPanel load={load} />;
}

function ReadyPanel({ load }: { readonly load: LoadReading }) {
  const { summary, monthPeak, tomorrowPeak, prices, demandBilled, timeZone, outlook } = load;
  const clock = (at: string) => clockOf(at, timeZone);
  const tomorrowOver = tomorrowPeak && monthPeak ? tomorrowPeak.loadKW - monthPeak.demandKW : null;
  const tomorrowPeakPeriod = tomorrowPeak && prices ? periodAt(prices, new Date(tomorrowPeak.at), timeZone) : null;
  // Warm only where a new highest would count: in a billed period, or anywhere when demand is not billed.
  const tomorrowRaises = tomorrowOver !== null && tomorrowOver > 0 && (!demandBilled || (tomorrowPeakPeriod?.demandRatePerKW ?? 0) > 0);
  const monthPeakPeriod = monthPeak && prices ? periodAt(prices, new Date(monthPeak.at), timeZone) : null;
  const over = outlook?.over ?? null;
  return (
    <div className="flex flex-col gap-3">
      <dl className="grid grid-cols-3 gap-4" aria-label="负荷最高">
        <Fact
          label="今日最高"
          value={summary.today?.demandKW ?? null}
          missing="今日统计未满 15 分钟"
          note={summary.today ? `${clock(summary.today.at)}${summary.todayLoadFactor !== null ? ` · 负荷率 ${formatDecimal(summary.todayLoadFactor * 100, 0)}%` : ''}` : null}
        />
        <Fact
          label="本月最高"
          value={monthPeak?.demandKW ?? null}
          missing="本月统计未满 15 分钟"
          note={monthPeak ? `${formatTime(monthPeak.at, timeZone)}${monthPeakPeriod ? ` · ${PERIOD_LABEL[monthPeakPeriod.periodCode]}时段` : ''}` : null}
        />
        <Fact
          label="明天最高（预测）"
          value={tomorrowPeak?.loadKW ?? null}
          missing={load.forecastState ?? '预测尚未覆盖明天'}
          warm={tomorrowRaises}
          note={tomorrowPeak
            ? `${clock(tomorrowPeak.at)}${tomorrowPeakPeriod ? ` · ${PERIOD_LABEL[tomorrowPeakPeriod.periodCode]}时段` : ''}${tomorrowOver !== null ? ` · ${tomorrowOver > 0 ? '高于' : '低于'}本月最高 ${formatDecimal(Math.abs(tomorrowOver), 1)} kW` : ''}`
            : null}
        />
      </dl>
      <LoadCurve
        rows={load.rows}
        days={load.days}
        now={load.now}
        monthPeakKW={monthPeak?.demandKW ?? null}
        over={over ? { at: Date.parse(over.at), loadKW: over.loadKW } : null}
        spans={load.spans}
        timeZone={timeZone}
        forecastNote={load.forecastState}
      />
    </div>
  );
}

/** Below the tab: demand-shaving cockpit when published, forecast hours close to the ceiling, then daily peaks. */
export function LoadBreakdown({ load, siteId, csrfToken }: {
  readonly load: LoadState;
  readonly siteId: string;
  readonly csrfToken?: string;
}) {
  if (load.state !== 'ready') return null;
  const { monthPeak, effectiveCeilingKW, demandShaving, demandPolicyEnabled, assetModel, now, outlook, hours, timeZone, forecastState } = load;
  const ceilingKW = effectiveCeilingKW ?? monthPeak?.demandKW ?? 0;
  const nearShown = outlook ? nearestRows(outlook.near, outlook.over) : [];
  const over = outlook?.over ?? null;
  return (
    <div className="flex flex-col gap-4">
      {demandShaving ? (
        <DemandShavingCard
          evaluation={demandShaving}
          assetModel={assetModel}
          now={now}
          siteId={siteId}
          timeZone={timeZone}
          csrfToken={csrfToken}
        />
      ) : demandPolicyEnabled === false ? (
        <Panel aria-label="需量削峰">
          <PanelHeader
            title="需量控制未启用"
            caption="开启后可提前预警 15 分钟最大需量冲顶，并给出错峰与调温削峰建议"
            action={<PanelLink to="/energy-analysis/billing" search={{ site: siteId, view: 'config' }}>前往计费设置开启</PanelLink>}
            wrap
          />
        </Panel>
      ) : null}
      {monthPeak && outlook && forecastState === null ? (
        <Panel aria-label="接近本月最高的时段">
          <PanelHeader
            title="接近本月最高的时段"
            caption={`预测达到${effectiveCeilingKW !== undefined ? '需量上限' : '本月最高'}的 ${formatDecimal(NEAR_PEAK_SHARE * 100, 0)}%（${formatDecimal(ceilingKW * NEAR_PEAK_SHARE, 0)} kW）的小时 · ${outlook.near.length > nearShown.length ? `共 ${outlook.near.length} 小时，列出最高的 ${nearShown.length} 小时` : `${hours.length} 小时预测中有 ${outlook.near.length} 小时`}`}
            wrap
          />
          {outlook.near.length === 0 ? (
            <p className="px-5 py-8 text-center text-sm text-muted-foreground">今天剩余和明天没有接近本月最高的时段</p>
          ) : (
            <NearPeakHours hours={nearShown} monthPeakKW={ceilingKW} over={over} action={over ? <ScheduleLink hour={over} siteId={siteId} timeZone={timeZone} /> : null} />
          )}
        </Panel>
      ) : null}
      <Panel aria-label="本月每日最高">
        <PanelHeader
          title="本月每日最高"
          caption={monthPeak ? `本月最高 ${formatDecimal(monthPeak.demandKW, 1)} kW · 出现在 ${formatTime(monthPeak.at, timeZone)}` : undefined}
        />
        <DailyPeaks bars={load.bars} monthPeakKW={monthPeak?.demandKW ?? null} />
      </Panel>
    </div>
  );
}

/** The header's line while the tab is open: what load is and how fresh its forecast is. */
export function LoadDescription({ forecast, timeZone, children }: {
  readonly forecast: { readonly quality: string; readonly origin: string } | null;
  readonly timeZone: string;
  readonly children?: ReactNode;
}) {
  return (
    <span className="flex flex-wrap items-center gap-x-1.5">
      {children}
      <span className="whitespace-nowrap">今天、明天和本月 · 每分钟刷新</span>
      {forecast ? (
        <>
          <span aria-hidden="true">·</span>
          <span className="whitespace-nowrap">{forecast.quality === 'VALID' ? '预测按近 7 天同时段' : '预测历史不足，暂按最近读数延续'}</span>
          <span aria-hidden="true">·</span>
          <span className="whitespace-nowrap">预测更新于 <span className="font-mono">{clockOf(forecast.origin, timeZone)}</span></span>
        </>
      ) : null}
    </span>
  );
}
