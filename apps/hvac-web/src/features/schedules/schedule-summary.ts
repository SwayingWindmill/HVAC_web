import type { OperatingException } from '../../api/generated/platformGateway.gen.ts';
import type { BigNumber } from '../../components/hvac/page-skeleton.tsx';
import type { PageStatusTone } from '../../components/hvac/page-skeleton-model.ts';
import { wallTime } from '../../lib/site-time.ts';
import {
  addCalendarDays,
  DAY_OF_WEEK_LABELS,
  formatMinuteOfDay,
  isoDayOfWeek,
  siteLocalDateString,
  type EffectiveScheduleRange,
} from './schedule-calendar-model.ts';
import { resolvePlanState, summarizeDeviations, type ScheduleDeviation } from './schedule-model.ts';

// The schedules page answers "did the plant keep to the plan, and what is waiting for a decision?". These are the
// status line and the numbers that answer it, from the range on screen.

export type ScheduleHistoryState = 'read' | 'loading' | 'error' | 'forbidden';

export interface ScheduleSummary {
  readonly status: { readonly tone: PageStatusTone; readonly text: string };
  readonly metrics: readonly BigNumber[];
}

const HISTORY_MISSING: Readonly<Record<Exclude<ScheduleHistoryState, 'read'>, string>> = {
  loading: '正在读取历史读数',
  error: '历史读数读取失败',
  forbidden: '当前账号无法读取历史读数',
};

/** "21:00", "明天 08:00" or "周五 08:00", in site time relative to today. */
function whenText(ms: number, todayDate: string, timezone: string): string {
  const date = siteLocalDateString(new Date(ms), timezone);
  const local = wallTime(new Date(ms), timezone);
  const time = formatMinuteOfDay(local.hour * 60 + local.minute);
  if (date === todayDate) return time;
  if (date === addCalendarDays(todayDate, 1)) return `明天 ${time}`;
  return `${DAY_OF_WEEK_LABELS[isoDayOfWeek(date)] ?? date.slice(5)} ${time}`;
}

export function buildScheduleSummary(input: {
  readonly range: EffectiveScheduleRange;
  readonly todayDate: string;
  readonly nowMs: number;
  readonly timezone: string;
  readonly deviations: readonly ScheduleDeviation[];
  readonly historyState: ScheduleHistoryState;
  readonly pendingExceptions: readonly OperatingException[];
}): ScheduleSummary {
  const metrics: BigNumber[] = [];

  const todayInView = input.range.startDate <= input.todayDate && input.todayDate <= input.range.endDate;
  if (todayInView) {
    const state = resolvePlanState(input.range, input.nowMs);
    metrics.push(
      state.kind === 'COOLING'
        ? { key: 'now', label: '现在', value: '供冷中', compare: `${whenText(state.stopMs, input.todayDate, input.timezone)} 停机` }
        : {
            key: 'now',
            label: '现在',
            value: '停机中',
            compare: state.nextStart
              ? `下次开机 ${whenText(state.nextStart.startMs, input.todayDate, input.timezone)}`
              : '显示的日期内没有供冷安排',
          },
    );
  }

  const totals = summarizeDeviations(input.deviations);
  if (input.historyState === 'read') {
    metrics.push({
      key: 'deviation-hours',
      label: '计划外开机',
      value: (totals.minutes / 60).toFixed(1),
      unit: '小时',
      compare: totals.count > 0 ? `${totals.count} 段` : '无',
      ...(totals.count > 0 ? { severity: 'minor' as const } : {}),
    });
    metrics.push(
      totals.count === 0
        ? { key: 'deviation-energy', label: '计划外多用电（估算）', value: '0', unit: 'kWh', compare: '按冷机平均功率估算' }
        : totals.energyKwh === null
          ? { key: 'deviation-energy', label: '计划外多用电（估算）', value: null, missingReason: '没有冷机功率读数' }
          : {
              key: 'deviation-energy',
              label: '计划外多用电（估算）',
              value: Math.round(totals.energyKwh).toLocaleString('zh-CN'),
              unit: 'kWh',
              compare: totals.energyPartial ? '部分时段没有功率读数，实际更多' : '按冷机平均功率估算',
            },
    );
  } else {
    const reason = HISTORY_MISSING[input.historyState];
    metrics.push({ key: 'deviation-hours', label: '计划外开机', value: null, missingReason: reason });
    metrics.push({ key: 'deviation-energy', label: '计划外多用电（估算）', value: null, missingReason: reason });
  }

  const pending = input.pendingExceptions.filter((item) => item.status === 'PENDING_APPROVAL');
  const earliest = pending.map((item) => item.startDate).sort()[0];
  metrics.push({
    key: 'pending',
    label: '待审批运行例外',
    value: String(pending.length),
    unit: '条',
    compare: earliest ? `最早 ${earliest.slice(5)} 生效` : '无',
  });

  return { status: buildStatus(input.historyState, totals.count, pending.length), metrics };
}

function buildStatus(historyState: ScheduleHistoryState, deviationCount: number, pendingCount: number): ScheduleSummary['status'] {
  if (historyState === 'error') {
    return { tone: 'warning', text: '历史读数读取失败，暂未核查计划外开机' };
  }
  const parts = [
    deviationCount > 0 ? `${deviationCount} 段计划外开机待核查` : null,
    pendingCount > 0 ? `${pendingCount} 条运行例外待审批` : null,
  ].filter((part): part is string => part !== null);
  if (parts.length > 0) {
    return { tone: deviationCount > 0 ? 'minor' : 'info', text: `${deviationCount + pendingCount} 项需要处理：${parts.join('，')}` };
  }
  if (historyState === 'forbidden') return { tone: 'normal', text: '当前账号无法读取历史读数，未核查计划外开机' };
  if (historyState === 'loading') return { tone: 'normal', text: '正在核查计划外开机' };
  return { tone: 'normal', text: '已过去的日期都按计划运行' };
}
