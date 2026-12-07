// What the 总览 page shows, from what its owners returned: savings and what more could be saved
// first (what customers care about most), then today against the same hours yesterday as the web
// overview shows it, then what needs handling (#664). Savings stay on top even before there are
// any: the card says why there are none yet, and the recommendation below it the same.

import { activeAlarms } from './alarm-api';
import { waitingCount } from './alarms';
import { changeBadge, grouped, type ChangeBadge } from './format';
import { GatewayError, type Gateway } from './gateway';
import type { Plant } from './plant';
import { monthProgress, type MonthProgress } from './goal';
import { hourlyElectricity, presentPlantNow } from './run';
import {
  EMPTY_SAVINGS_TOTALS,
  loadSavingsMeasures,
  loadSavingsSummary,
  savingsCard,
  type NoSavingsReason,
  type SavingsCard,
  type SavingsTotals,
} from './savings';
import {
  compareWithYesterday,
  fetchRecentDays,
  hasRecentHourlyReading,
  queryNonEmptyHourly,
  sameHoursWindows,
  siteDayBounds,
  summarize,
  todayStart,
  type DayBounds,
  type EnergySummary,
  type HourPoint,
  type SiteScope,
} from './today';

type Loaded<T> = ({ readonly status: 'ok' } & T) | { readonly status: 'error' };

/** The optimization owner's latest recommendation, as published. */
export interface Recommendation {
  readonly createdAt: string;
  readonly baseline: { readonly supplyTempC: number };
  readonly candidate: { readonly supplyTempC: number };
  readonly expectedImpact: { readonly energySavingKWhPerDay: number; readonly costSavingPerDay: number };
  readonly risk: { readonly level: 'LOW' | 'MEDIUM' | 'HIGH'; readonly comfortMarginC: number };
}

export interface OverviewInputs {
  readonly savings: Loaded<{ readonly card: SavingsCard }>;
  readonly recommendation: Loaded<{ readonly latest: Recommendation | null }>;
  /** `empty`: the Site has no electricity reading today or yesterday, so there is no day to compare. */
  readonly energy: Loaded<{
    readonly today: EnergySummary;
    readonly change: { readonly electricity: number | null; readonly cooling: number | null; readonly cop: number | null; readonly cost: number | null };
  }> | { readonly status: 'empty' };
  /** `waiting`: the alarms happening that no one has acknowledged, the red dot on 告警. */
  readonly alarms: Loaded<{ readonly active: number; readonly complete: boolean; readonly waiting: number }>;
}

export interface Metric {
  readonly label: string;
  /** Its lucide icon in assets/icon. */
  readonly icon: string;
  readonly value: string;
  readonly unit: string;
  readonly badge: ChangeBadge | null;
}

const NO_SAVINGS: Readonly<Record<NoSavingsReason, string>> = {
  NO_MEASURE: '还没有在统计的节能措施',
  BASELINE_UNTRUSTED: '对比基线不可靠，暂时不统计',
  FIRST_DAY_PENDING: '措施实施满 24 小时后，第二天开始算',
};
const UNREADABLE = '暂时读不到，下拉刷新再试';

const RISK: Readonly<Record<Recommendation['risk']['level'], ChangeBadge>> = {
  LOW: { text: '低风险', tone: 'good' },
  MEDIUM: { text: '中风险', tone: 'neutral' },
  HIGH: { text: '高风险', tone: 'bad' },
};

const money = (value: number) => `¥${grouped(value)}`;

const SET_UP_SAVINGS = '在电脑网页「能源分析 → 节能项目」登记措施后，这里显示省了多少。';
const SET_UP_RECOMMENDATION = '在电脑网页「能源分析 → 优化建议」生成后，这里显示还能省多少。';

/** No amount yet: a dash, why, and where on the web to set it up when that is what is missing. */
const noSavings = (detail: string, hint: string) => ({ amount: '—', detail, measures: [], hint });

function presentSavings(input: OverviewInputs['savings']) {
  if (input.status === 'error') return noSavings(UNREADABLE, '');
  const { saved, why, measures } = input.card;
  if (saved === null) return noSavings(NO_SAVINGS[why ?? 'NO_MEASURE'], why === 'FIRST_DAY_PENDING' ? '' : SET_UP_SAVINGS);
  const rows = measures.filter((measure) => measure.totals.days > 0).map((measure) => ({
    id: measure.id,
    name: measure.name,
    amount: money(measure.totals.avoidedCost),
    detail: `本月统计 ${measure.totals.days} 天 · 少用电 ${grouped(measure.totals.avoidedKWh)} kWh`,
  }));
  const rate = saved.rate === null ? '' : ` · 比不做措施少 ${grouped(saved.rate * 100, 1)}%`;
  return { amount: money(saved.cost), detail: `少用电 ${grouped(saved.kWh)} kWh${rate}`, measures: rows, hint: '' };
}

function presentRecommendation(input: OverviewInputs['recommendation']) {
  if (input.status === 'error') return { title: UNREADABLE, detail: '', risk: null, empty: false };
  const latest = input.latest;
  // Nothing to do yet: the card is left out, so the first screen keeps today's figures.
  if (latest === null) return { title: '还没有优化建议', detail: SET_UP_RECOMMENDATION, risk: null, empty: true };
  const from = grouped(latest.baseline.supplyTempC, 1);
  // The same threshold as the web: a change under 0.05 °C keeps the supply temperature.
  const action = Math.abs(latest.candidate.supplyTempC - latest.baseline.supplyTempC) >= 0.05
    ? `冷冻水供水 ${from} → ${grouped(latest.candidate.supplyTempC, 1)} °C`
    : `保持供水 ${from} °C`;
  return {
    title: `${action}，预计每天再省 ${money(latest.expectedImpact.costSavingPerDay)}`,
    detail: `少用电 ${grouped(latest.expectedImpact.energySavingKWhPerDay)} kWh/天`,
    risk: RISK[latest.risk.level] as ChangeBadge | null,
    empty: false,
  };
}

/** `happening` shows the red alarm icon; unreadable alarms do not. */
function presentAlarms(input: OverviewInputs['alarms']) {
  if (input.status === 'error') return { count: '—', waiting: '', happening: false };
  const count = `${input.active}${input.complete ? '' : '+'}`;
  const happening = input.active > 0;
  if (!happening) return { count, waiting: '', happening };
  // With only the first page read, the rest may be waiting: say only what is known.
  if (input.waiting === 0) return { count, waiting: input.complete ? '都有人确认了' : '', happening };
  return { count, waiting: `${input.complete ? '' : '至少 '}${input.waiting} 条没人确认`, happening };
}

/** The change from yesterday in words: 少用 / 多用 for electricity, 高 / 低 for efficiency. */
function changeWords(change: number | null, more: string, less: string, sense: 'less-is-better' | 'more-is-better') {
  const badge = changeBadge(change, sense);
  if (badge === null || change === null) return null;
  if (badge.text === '持平') return { text: `跟昨天同时段持平`, tone: 'neutral' as const };
  return { text: `${change > 0 ? more : less} ${Math.abs(Math.round(change * 1000) / 10).toFixed(1)}%`, tone: badge.tone };
}

/**
 * 今天 (照「健康」的图表卡): two big numbers, one line that says what they mean, then the chart.
 * Cooling and efficiency go to the 冷站 list below, one row each.
 */
function presentEnergy(input: OverviewInputs['energy']) {
  const none = { headline: [] as Metric[], summary: null, cooling: null, cop: null, copNote: '' };
  if (input.status === 'error') return { state: 'error' as const, ...none, note: '今天的用能暂时读不到，下拉刷新再试。' };
  if (input.status === 'empty') return { state: 'empty' as const, ...none, note: '这个站点今天和昨天都没有用电读数。' };
  const { today, change } = input;
  const electricity: Metric = { label: '空调用电', icon: 'zap', value: grouped(today.electricityKWh, 0), unit: today.electricityKWh === null ? '' : 'kWh', badge: changeBadge(change.electricity, 'less-is-better') };
  // A Site without a tariff has no cost to show, as on the web.
  const cost: Metric | null = today.costCNY === null ? null : { label: '电费（估算）', icon: 'receipt', value: money(today.costCNY), unit: '', badge: changeBadge(change.cost, 'less-is-better') };
  const used = changeWords(change.electricity, '比昨天同时段多用', '比昨天同时段少用', 'less-is-better');
  const efficiency = changeWords(change.cop, '能效比昨天高', '能效比昨天低', 'more-is-better');
  return {
    state: 'ok' as const,
    headline: cost === null ? [electricity] : [electricity, cost],
    summary: used,
    cooling: { label: '供冷量', icon: 'snowflake', value: grouped(today.coolingKWh, 0), unit: today.coolingKWh === null ? '' : 'kWh', badge: changeBadge(change.cooling, 'neutral') } as Metric,
    cop: { label: '综合能效', icon: 'gauge', value: grouped(today.cop, 2), unit: '', badge: changeBadge(change.cop, 'more-is-better') } as Metric,
    copNote: efficiency === null || efficiency.tone === 'neutral' ? '' : `${efficiency.text}，点开看每小时`,
    note: '',
  };
}

export function presentOverview(inputs: OverviewInputs) {
  return {
    savings: presentSavings(inputs.savings),
    recommendation: presentRecommendation(inputs.recommendation),
    energy: presentEnergy(inputs.energy),
    alarms: presentAlarms(inputs.alarms),
  };
}

export interface OverviewCharts {
  readonly electricity: ReturnType<typeof hourlyElectricity>;
}

export interface OverviewDeps<S extends SiteScope = SiteScope> {
  readonly gateway: Gateway;
  readonly loadPlant: (site: S) => Promise<Plant>;
}

async function loadRecommendation(client: Pick<Gateway, 'get'>, siteId: string): Promise<OverviewInputs['recommendation']> {
  try {
    return { status: 'ok', latest: await client.get<Recommendation>(`/api/v1/sites/${siteId}/optimization/recommendations/latest`) };
  } catch (error) {
    // No recommendation published yet.
    if (error instanceof GatewayError && error.status === 404) return { status: 'ok', latest: null };
    throw error;
  }
}

const settled = <T>(result: PromiseSettledResult<T>, failed: T): T => (result.status === 'fulfilled' ? result.value : failed);

function presentEnergySnapshot(
  todayElectricity: readonly HourPoint[],
  todayCooling: readonly HourPoint[],
  yesterdayElectricity: readonly HourPoint[],
  yesterdayCooling: readonly HourPoint[],
  start: string,
  now: Date,
  yesterdayStart?: string,
): { readonly energy: OverviewInputs['energy']; readonly charts: OverviewCharts } {
  const today = summarize(todayElectricity, todayCooling);
  const yesterday = summarize(yesterdayElectricity, yesterdayCooling);
  return {
    energy: { status: 'ok', today, change: compareWithYesterday(today, yesterday) },
    charts: {
      electricity: hourlyElectricity(todayElectricity, yesterdayElectricity, start, now, yesterdayStart),
    },
  };
}

interface EnergyAndSavingsLoad {
  readonly energy: OverviewInputs['energy'];
  readonly charts: OverviewCharts | null;
  readonly totalsResult: PromiseSettledResult<SavingsTotals>;
  /** The start of the Site's day today, when known: where the month ring's today tick sits. */
  readonly start: string | null;
}

async function loadBoundedEnergyAndSavings(
  gateway: Gateway,
  site: SiteScope,
  now: Date,
  bounds: DayBounds,
): Promise<EnergyAndSavingsLoad> {
  const windows = sameHoursWindows(bounds.todayStart, now, bounds.yesterdayStart);
  const recentElectricityPromise = queryNonEmptyHourly(gateway, site, 'electricity', {
    from: bounds.yesterdayStart,
    to: now.toISOString(),
  });
  const todayCoolingPromise = queryNonEmptyHourly(gateway, site, 'cooling', windows.today);
  const yesterdayElectricityPromise = queryNonEmptyHourly(gateway, site, 'electricity', windows.yesterday);
  const yesterdayCoolingPromise = queryNonEmptyHourly(gateway, site, 'cooling', windows.yesterday);

  // Only skip savings/summary when electricity succeeded and confirmed zero recent readings.
  const totalsPromise: Promise<SavingsTotals> = recentElectricityPromise.then(
    (hours) => (hasRecentHourlyReading(hours, bounds, now)
      ? loadSavingsSummary(gateway, site.id, bounds.todayStart)
      : EMPTY_SAVINGS_TOTALS),
    () => loadSavingsSummary(gateway, site.id, bounds.todayStart),
  );

  const [recentElecResult, todayCoolResult, yesterdayElecResult, yesterdayCoolResult, totalsResult] =
    await Promise.allSettled([
      recentElectricityPromise,
      todayCoolingPromise,
      yesterdayElectricityPromise,
      yesterdayCoolingPromise,
      totalsPromise,
    ]);

  let energy: OverviewInputs['energy'] = { status: 'error' };
  let charts: OverviewCharts | null = null;
  if (recentElecResult.status === 'fulfilled') {
    if (!hasRecentHourlyReading(recentElecResult.value, bounds, now)) {
      energy = { status: 'empty' };
    } else if (
      todayCoolResult.status === 'fulfilled'
      && yesterdayElecResult.status === 'fulfilled'
      && yesterdayCoolResult.status === 'fulfilled'
    ) {
      const todayFromMs = Date.parse(bounds.todayStart);
      const nowMs = now.getTime();
      const todayElectricity = recentElecResult.value.filter((point) => {
        const at = Date.parse(point.periodStart);
        return at >= todayFromMs && at < nowMs;
      });
      ({ energy, charts } = presentEnergySnapshot(
        todayElectricity,
        todayCoolResult.value,
        yesterdayElecResult.value,
        yesterdayCoolResult.value,
        bounds.todayStart,
        now,
        bounds.yesterdayStart,
      ));
    }
  }
  return { energy, charts, totalsResult, start: bounds.todayStart };
}

async function loadFallbackEnergyAndSavings(
  gateway: Gateway,
  site: SiteScope,
  now: Date,
): Promise<EnergyAndSavingsLoad> {
  // Reject totalsPromise if fetchRecentDays fails so upstream outages never mask savings as pending.
  const startPromise = fetchRecentDays(gateway, site, now).then((days) => todayStart(days, now));
  const totalsPromise: Promise<SavingsTotals> = startPromise.then((start) => (
    start === null ? EMPTY_SAVINGS_TOTALS : loadSavingsSummary(gateway, site.id, start)
  ));
  const energyPromise = startPromise.then(async (start) => {
    if (start === null) return { energy: { status: 'empty' as const }, charts: null };
    const windows = sameHoursWindows(start, now);
    const [todayElectricity, todayCooling, yesterdayElectricity, yesterdayCooling] = await Promise.all([
      queryNonEmptyHourly(gateway, site, 'electricity', windows.today),
      queryNonEmptyHourly(gateway, site, 'cooling', windows.today),
      queryNonEmptyHourly(gateway, site, 'electricity', windows.yesterday),
      queryNonEmptyHourly(gateway, site, 'cooling', windows.yesterday),
    ]);
    return presentEnergySnapshot(todayElectricity, todayCooling, yesterdayElectricity, yesterdayCooling, start, now);
  });

  const [energyResult, totalsResult, startResult] = await Promise.allSettled([energyPromise, totalsPromise, startPromise]);
  const start = startResult.status === 'fulfilled' ? startResult.value : null;
  if (energyResult.status === 'fulfilled') {
    return { ...energyResult.value, totalsResult, start };
  }
  return { energy: { status: 'error' }, charts: null, totalsResult, start };
}

/** Loads overview owners concurrently while slicing yesterday up to now for exact partial-hour parity. */
export async function loadOverview<S extends SiteScope>(deps: OverviewDeps<S>, site: S, now: Date = new Date()) {
  const localBounds = siteDayBounds(now, site.timezone);
  const energyAndSavingsPromise = localBounds !== null
    ? loadBoundedEnergyAndSavings(deps.gateway, site, now, localBounds)
    : loadFallbackEnergyAndSavings(deps.gateway, site, now);
  const measuresPromise = loadSavingsMeasures(deps.gateway, site.id);
  const recommendationPromise = loadRecommendation(deps.gateway, site.id);
  const alarmsPromise = activeAlarms(deps.gateway, site.id);
  const plantPromise = deps.loadPlant(site);

  const [energyAndSavings, [measuresResult, recommendation, alarms, plant]] = await Promise.all([
    energyAndSavingsPromise,
    Promise.allSettled([measuresPromise, recommendationPromise, alarmsPromise, plantPromise]),
  ]);

  const { energy, charts, totalsResult, start } = energyAndSavings;
  const savings: OverviewInputs['savings'] = totalsResult.status === 'fulfilled' && measuresResult.status === 'fulfilled'
    ? { status: 'ok', card: savingsCard(totalsResult.value, measuresResult.value) }
    : { status: 'error' };

  const inputs: OverviewInputs = {
    savings,
    recommendation: settled<OverviewInputs['recommendation']>(recommendation, { status: 'error' }),
    energy,
    alarms: alarms.status === 'fulfilled'
      ? { status: 'ok', active: alarms.value.alarms.length, complete: alarms.value.complete, waiting: waitingCount(alarms.value.alarms) }
      : { status: 'error' },
  };
  const waiting = inputs.alarms.status === 'ok' ? inputs.alarms.waiting : null;
  return {
    inputs,
    waiting,
    charts,
    month: (start === null ? null : monthProgress(start, totalsResult.status === 'fulfilled' ? totalsResult.value.days : 0)) as MonthProgress | null,
    plant: plant.status === 'fulfilled'
      ? { failed: false, now: presentPlantNow(plant.value) }
      : { failed: true, now: null },
  };
}
