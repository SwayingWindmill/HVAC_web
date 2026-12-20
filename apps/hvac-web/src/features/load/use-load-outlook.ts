import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { siteAssetModelQuery } from '@/api/site-asset-model';
import { siteTariffQuery } from '@/api/site-tariff';
import type { SiteAssetModel } from '@/api/generated/platformGateway.gen';
import { siteDemandPolicyQuery } from '@/features/billing/query';
import { periodWindow, previousWindow, siteDayKey } from '@/features/energy-analysis/consumption/model';
import type { SiteTariffWithCalendar } from '@/features/tariff/tariff-model';
import { useNow } from '@/hooks/use-now';
import { demandSummary, type DemandSummary } from './demand-model';
import { forecastBetween, forecastPeak } from './forecast-model';
import {
  activeDemandCeilingKW,
  billsDemand,
  demandOutlook,
  expensiveSpans,
  loadCurveRows,
  loadDays,
  nearestQuarter,
  outlookHours,
  type DemandOutlook,
  type DemandShavingEvaluation,
  type LoadCurveRow,
  type LoadDays,
  type OutlookHour,
} from './load-model';
import { plantPowerPoint, siteDemandShavingQuery, siteLoadForecastQuery, useDemandChunks } from './query';
import type { DailyPeakBar } from './components/DailyPeaks';

/** Everything the load tab shows, once the plant meter's quarter-hours are read. */
export interface LoadReading {
  readonly now: number;
  readonly timeZone: string;
  readonly summary: DemandSummary;
  readonly monthPeak: DemandSummary['month'];
  readonly effectiveCeilingKW: number | undefined;
  readonly demandPolicyEnabled: boolean | null;
  readonly demandShaving: DemandShavingEvaluation | null;
  readonly assetModel: SiteAssetModel | undefined;
  readonly days: LoadDays;
  readonly rows: readonly LoadCurveRow[];
  readonly spans: ReturnType<typeof expensiveSpans>;
  readonly hours: readonly OutlookHour[];
  readonly outlook: DemandOutlook | null;
  readonly tomorrowPeak: ReturnType<typeof forecastPeak>;
  readonly bars: readonly DailyPeakBar[];
  /** Null when the Site has no Tariff: no price periods, no demand charge. */
  readonly prices: SiteTariffWithCalendar | undefined;
  readonly demandBilled: boolean;
  /** Why there is no forecast to read; null when there is one. */
  readonly forecastState: string | null;
}

export type LoadState =
  | { readonly state: 'pending' }
  | { readonly state: 'noMeter' }
  | { readonly state: 'error'; readonly retry: () => void }
  | ({ readonly state: 'ready' } & LoadReading);

/**
 * The plant's electrical load: the quarter-hour average power of the HVAC total meter, the figure a
 * demand charge is billed on, with this month's highest and the forecast for the rest of today and tomorrow.
 * Independent of 能耗分析's period: load always reads today, tomorrow and this month.
 */
export function useLoadOutlook({ siteId, timeZone, csrfToken }: { readonly siteId: string; readonly timeZone: string; readonly csrfToken: string }) {
  const queryClient = useQueryClient();
  const now = useNow(60_000);
  const registry = useQuery(siteAssetModelQuery(siteId));
  const point = useMemo(() => (registry.data ? plantPowerPoint(registry.data) : null), [registry.data]);
  const nowDate = useMemo(() => new Date(now), [now]);
  const demandFrom = useMemo(
    () => new Date(Math.min(periodWindow('month', nowDate, timeZone).from.getTime(), previousWindow('today', nowDate, timeZone).from.getTime())),
    [nowDate, timeZone],
  );
  const demand = useDemandChunks({ siteId, timezone: timeZone, csrfToken, point, from: demandFrom, to: nowDate, now: nowDate, refetchIntervalMs: 60_000 });
  const forecast = useQuery(siteLoadForecastQuery(siteId));
  const tariff = useQuery(siteTariffQuery(siteId));
  const demandPolicy = useQuery(siteDemandPolicyQuery(siteId));
  const demandShavingEnabled = demandPolicy.data?.enabled === true && demandPolicy.data.billingMode !== 'NONE';
  const demandPolicyEnabled: boolean | null =
    demandPolicy.isPending || demandPolicy.isError || !demandPolicy.data ? null : demandShavingEnabled;
  const demandShaving = useQuery({ ...siteDemandShavingQuery(siteId), enabled: demandShavingEnabled });
  const prices = tariff.data ?? undefined;
  const demandBilled = billsDemand(prices);

  const days = useMemo(() => loadDays(nowDate, timeZone), [nowDate, timeZone]);
  const quarters = useMemo(() => demand.data ?? [], [demand.data]);
  const summary = useMemo(() => (demand.data ? demandSummary(demand.data, nowDate, timeZone) : null), [demand.data, nowDate, timeZone]);
  // Forecast points start at the forecast origin, off the quarter-hour; the tab reads each at the nearest one.
  const ahead = useMemo(
    () => (forecast.data ? forecastBetween(forecast.data, days.today, days.end).map((item) => ({ ...item, at: new Date(nearestQuarter(item.at)).toISOString() })) : []),
    [forecast.data, days],
  );
  const tomorrowPeak = useMemo(() => forecastPeak(ahead.filter((item) => Date.parse(item.at) >= days.tomorrow)), [ahead, days]);
  const rows = useMemo(() => loadCurveRows(quarters, ahead, days), [quarters, ahead, days]);
  const spans = useMemo(() => (prices ? expensiveSpans(prices, days, timeZone) : []), [prices, days, timeZone]);
  const hours = useMemo(() => outlookHours(ahead, quarters, days, prices, timeZone), [ahead, quarters, days, prices, timeZone]);
  const monthPeak = summary?.month ?? null;
  const effectiveCeilingKW = useMemo(
    () => (monthPeak ? activeDemandCeilingKW(demandPolicy.data, monthPeak.demandKW) : undefined),
    [demandPolicy.data, monthPeak],
  );
  const outlook = useMemo(
    () => (monthPeak ? demandOutlook(hours, monthPeak.demandKW, demandBilled, effectiveCeilingKW) : null),
    [hours, monthPeak, demandBilled, effectiveCeilingKW],
  );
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

  const forecastState = forecast.isPending ? '正在读取预测'
    : forecast.isError ? '预测暂时无法读取'
      : forecast.data === null || ahead.length === 0 ? '还没有负荷预测' : null;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['forecast', siteId] });
    void queryClient.invalidateQueries({ queryKey: ['demand-chunk', siteId] });
    void queryClient.invalidateQueries({ queryKey: ['demand-shaving', siteId] });
    void queryClient.invalidateQueries({ queryKey: ['accounting-demand-policy', siteId] });
  };

  const load: LoadState = registry.isPending || tariff.isPending || (point !== null && demand.isPending) ? { state: 'pending' }
    : point === null ? { state: 'noMeter' }
      : demand.isError || !summary ? { state: 'error', retry: () => void demand.refetch() }
        : {
            state: 'ready',
            now,
            timeZone,
            summary,
            monthPeak,
            effectiveCeilingKW,
            demandPolicyEnabled,
            demandShaving: demandShaving.data ?? null,
            assetModel: registry.data,
            days,
            rows,
            spans,
            hours,
            outlook,
            tomorrowPeak,
            bars,
            prices,
            demandBilled,
            forecastState,
          };

  return { load, forecast: forecast.data ?? null, refresh };
}
