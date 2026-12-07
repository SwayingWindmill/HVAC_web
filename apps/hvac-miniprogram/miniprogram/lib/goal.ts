// The overview's hero (第十四轮「原生清爽」): this month's savings as a ring, like 健身's activity
// ring. With a monthly goal the ring fills toward it; without one it fills toward the month-end
// forecast. A black tick marks today, so the ring says at a glance whether savings keep up with time.
//
// The goal is the Site's own number, kept on this phone until the platform stores goals (none yet).

import { grouped } from './format';
import { monthToDate } from './savings';

export interface MonthProgress {
  /** Today's date in the Site's month, from 1. */
  readonly day: number;
  /** Days in the Site's month. */
  readonly length: number;
  /** The verified days the savings total covers. */
  readonly countedDays: number;
}

/** The Site's month as of the start of its day today. */
export function monthProgress(todayStart: string, countedDays: number): MonthProgress {
  const { to } = monthToDate(todayStart);
  const [year, month, day] = to.split('-').map(Number);
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { day, length, countedDays };
}

export interface GoalStorage {
  get(key: string): unknown;
  set(key: string, value: number | ''): void;
}

const key = (siteId: string) => `savings-goal:${siteId}`;

/** The goal set for this Site on this phone, or null. */
export function readGoal(storage: GoalStorage, siteId: string): number | null {
  const value = Number(storage.get(key(siteId)));
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Reads what the person typed: a whole number of yuan, commas and ¥ allowed; empty clears the goal. */
export function parseGoal(text: string): number | null | 'invalid' {
  const cleaned = text.replace(/[¥,，\s]/g, '');
  if (cleaned === '') return null;
  const value = Number(cleaned);
  return Number.isFinite(value) && value > 0 && value < 100_000_000 ? Math.round(value) : 'invalid';
}

export function writeGoal(storage: GoalStorage, siteId: string, goal: number | null): void {
  storage.set(key(siteId), goal ?? '');
}

export const goalText = (goal: number | null) => (goal === null ? '未设置' : `¥${grouped(goal)} / 月`);

export interface GoalRing {
  readonly amount: string;
  /** Under the amount: the goal, or nothing. */
  readonly target: string;
  /** How far round the ring is filled, 0–360. */
  readonly fill: number;
  /** Where today's tick sits, 0–360; null without a known month. */
  readonly today: number | null;
  /** The sentence under the ring, and its colour. */
  readonly line: string;
  readonly tone: 'good' | 'warn' | 'neutral';
}

const money = (value: number) => `¥${grouped(value)}`;
const degrees = (share: number) => Math.round(Math.max(0, Math.min(1, share)) * 3600) / 10;

/**
 * The ring for what the Site saved this month. `saved` is null until a verified day exists; `why`
 * is then the sentence that says why.
 */
export function presentGoalRing(saved: number | null, why: string, month: MonthProgress | null, goal: number | null): GoalRing {
  const today = month === null ? null : degrees(month.day / month.length);
  if (saved === null) return { amount: '—', target: goal === null ? '' : `目标 ${money(goal)}`, fill: 0, today, line: why, tone: 'neutral' };
  const forecast = month !== null && month.countedDays > 0 ? Math.round((saved / month.countedDays) * month.length) : null;
  if (goal !== null) {
    const fill = degrees(saved / goal);
    if (saved >= goal) return { amount: money(saved), target: `目标 ${money(goal)}`, fill, today, line: '本月目标已经达成', tone: 'good' };
    if (forecast === null) return { amount: money(saved), target: `目标 ${money(goal)}`, fill, today, line: '', tone: 'neutral' };
    return forecast >= goal
      ? { amount: money(saved), target: `目标 ${money(goal)}`, fill, today, line: '进度跟得上时间，月底能达标', tone: 'good' }
      : { amount: money(saved), target: `目标 ${money(goal)}`, fill, today, line: `照现在的速度，月底约 ${money(forecast)}，还差 ${money(goal - forecast)}`, tone: 'warn' };
  }
  if (forecast === null) return { amount: money(saved), target: '', fill: 0, today, line: '', tone: 'neutral' };
  return { amount: money(saved), target: '', fill: degrees(forecast > 0 ? saved / forecast : 0), today, line: `照现在的速度，月底约省 ${money(forecast)}`, tone: 'neutral' };
}

