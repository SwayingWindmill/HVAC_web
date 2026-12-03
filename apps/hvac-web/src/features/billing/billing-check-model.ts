import type { SiteCalendarHoliday, CounterAuditSummary } from '../../api/accounting-config.ts';
import type { UtilityBill } from '../../api/generated/platformGateway.gen.ts';
import { formatDecimal, type SeverityLevel } from '../../lib/operator-format.ts';
import type { MonthlyBudgetProgressSummary } from './billing-budget-model.ts';
import type { UtilityBillReconciliation } from './billing-model.ts';

/**
 * A chiller-plant bill whose billed kWh differs from the platform's own meter reading by more than this share
 * is listed for checking. Below it the gap is within normal meter class and reading-time tolerance.
 */
export const BILL_VARIANCE_ATTENTION_RATIO = 0.02;

/** The bill the month's headline numbers come from: confirmed before draft, chiller plant before whole building. */
export function pickPrimaryMonthBill(bills: readonly UtilityBill[]): UtilityBill | null {
  const rank = (bill: UtilityBill) =>
    (bill.status === 'CONFIRMED' ? 0 : 2) + (bill.meterScope === 'CHILLER_PLANT' ? 0 : 1);
  return [...bills].sort((left, right) => rank(left) - rank(right))[0] ?? null;
}

export type BillCheck =
  | { readonly kind: 'NONE' }
  | { readonly kind: 'PENDING' }
  | {
      readonly kind: 'DIRECT';
      readonly varianceRatio: number | null;
      readonly varianceKwh: number | null;
      readonly exceeds: boolean;
    }
  | {
      readonly kind: 'ALLOCATION';
      readonly shareRatio: number | null;
      readonly financeOverride: boolean;
      readonly meterExceedsBuilding: boolean;
    };

export function summarizeBillCheck(
  bill: UtilityBill | null,
  reconciliation: UtilityBillReconciliation | null,
): BillCheck {
  if (!bill) return { kind: 'NONE' };
  if (!reconciliation || reconciliation.bill.id !== bill.id) return { kind: 'PENDING' };
  if (reconciliation.mode === 'DIRECT_VARIANCE') {
    const ratio = reconciliation.energyVarianceRatio;
    return {
      kind: 'DIRECT',
      varianceRatio: ratio,
      varianceKwh: reconciliation.energyVarianceKwh,
      exceeds: ratio !== null && Math.abs(ratio) > BILL_VARIANCE_ATTENTION_RATIO,
    };
  }
  return {
    kind: 'ALLOCATION',
    shareRatio: reconciliation.effectiveShareRatio,
    financeOverride: reconciliation.shareSource === 'FINANCE_OVERRIDE',
    meterExceedsBuilding: reconciliation.meterExceedsBuilding && reconciliation.shareSource !== 'FINANCE_OVERRIDE',
  };
}

export interface ReadingAnomalySummary {
  /** Readings the platform threw out: zero drops, spikes and backward steps. They make the platform's kWh low. */
  readonly invalid: number;
  /** Meter resets and rollovers the platform joined up on its own. */
  readonly joined: number;
}

export function summarizeReadingAnomalies(summary: CounterAuditSummary): ReadingAnomalySummary {
  return {
    invalid: summary.zeroDropCount + summary.spikeCount + summary.invalidDecreaseCount,
    joined: summary.resetCount + summary.rolloverCount,
  };
}

const INVALID_TRANSITIONS: ReadonlySet<string> = new Set([
  'INVALID_ZERO_DROP',
  'INVALID_SPIKE',
  'INVALID_DECREASE',
  'INVALID',
]);

/** Site-local days (YYYY-MM-DD) on which a reading was thrown out, for the marks over the daily bars. */
export function invalidReadingDayKeys(
  items: readonly { readonly periodEnd: string; readonly transitionType: string }[],
  dayKeyOf: (instant: Date) => string,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const item of items) {
    if (!INVALID_TRANSITIONS.has(item.transitionType)) continue;
    const ms = Date.parse(item.periodEnd);
    // periodEnd is exclusive: a reading ending at 00:00 belongs to the day before.
    if (Number.isFinite(ms)) keys.add(dayKeyOf(new Date(ms - 1)));
  }
  return keys;
}

/**
 * Days of the month billed at the non-working-day price: Saturdays and Sundays, plus site holidays, minus the
 * make-up working days the site calendar marks as weekdays.
 */
export function nonWorkdayKeys(
  billingMonth: string,
  daysInMonth: number,
  holidays: readonly SiteCalendarHoliday[],
): ReadonlySet<string> {
  const overrides = new Map(holidays.map((holiday) => [holiday.holidayDate, holiday.dayType]));
  const year = Number(billingMonth.slice(0, 4));
  const month = Number(billingMonth.slice(5, 7));
  const keys = new Set<string>();
  for (let day = 1; day <= daysInMonth; day += 1) {
    const key = `${billingMonth}-${String(day).padStart(2, '0')}`;
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const override = overrides.get(key);
    const isNonWorkday =
      override === 'HOLIDAY' || override === 'WEEKEND'
        ? true
        : override === 'WEEKDAY'
          ? false
          : weekday === 0 || weekday === 6;
    if (isNonWorkday) keys.add(key);
  }
  return keys;
}

/** Calendar years whose holidays the selected month depends on: its own year, and next year from November on. */
export function holidayYearsToCheck(billingMonth: string): readonly number[] {
  const year = Number(billingMonth.slice(0, 4));
  const month = Number(billingMonth.slice(5, 7));
  return month >= 11 ? [year, year + 1] : [year];
}

export interface RatioChange {
  /** Site-local date the new ratio took effect, MM-DD. */
  readonly effectiveDay: string;
  readonly ctRatio: number;
  readonly ptRatio: number;
}

export type AttentionAction =
  | { readonly kind: 'inspect-bill'; readonly billId: string; readonly label: string }
  | { readonly kind: 'create-bill' }
  | { readonly kind: 'budget' }
  | { readonly kind: 'anomalies' }
  | { readonly kind: 'config' };

export interface AttentionItem {
  readonly key: string;
  readonly severity: SeverityLevel;
  readonly title: string;
  readonly detail: string;
  readonly action: AttentionAction | null;
}

const SEVERITY_RANK: Readonly<Record<SeverityLevel, number>> = {
  critical: 0,
  major: 1,
  minor: 2,
  warning: 3,
  info: 4,
};

export function formatSignedDecimal(value: number, digits: number): string {
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${formatDecimal(Math.abs(value), digits)}`;
}

export function formatSignedKwh(kwh: number): string {
  return `${formatSignedDecimal(kwh, 0)} kWh`;
}

/**
 * What needs doing about the selected month's electricity bill, most severe first. Each item names the fact
 * and carries the one action that settles it; nothing here changes how cost is calculated.
 */
export function buildBillingAttention(input: {
  readonly summary: MonthlyBudgetProgressSummary;
  readonly electricityReady: boolean;
  readonly monthBills: readonly UtilityBill[];
  readonly primaryBill: UtilityBill | null;
  readonly billCheck: BillCheck;
  readonly anomalies: ReadingAnomalySummary | null;
  readonly ratioChanges: readonly RatioChange[];
  readonly yearsWithoutHolidays: readonly number[];
  readonly canManageBilling: boolean;
}): AttentionItem[] {
  const { summary, electricityReady, monthBills, primaryBill, billCheck, anomalies, canManageBilling } = input;
  const items: AttentionItem[] = [];
  const isPast = summary.window.state === 'PAST';

  if (electricityReady && summary.budgetAmountCny !== null) {
    const spent = summary.cumulativeEstimatedCny;
    if (spent !== null && spent > summary.budgetAmountCny) {
      items.push({
        key: 'budget-exceeded',
        severity: 'major',
        title: `估算电费已超预算 ¥${formatDecimal(spent - summary.budgetAmountCny, 0)}`,
        detail: `累计 ¥${formatDecimal(spent, 0)}，预算 ¥${formatDecimal(summary.budgetAmountCny, 0)}`,
        action: canManageBilling ? { kind: 'budget' } : null,
      });
    } else if (!isPast && summary.projectedOverrunCny !== null && summary.projectedOverrunCny > 0) {
      items.push({
        key: 'budget-projected',
        severity: 'minor',
        title: `预计全月超预算 ¥${formatDecimal(summary.projectedOverrunCny, 0)}`,
        detail: `按已过天数的日均电费推到月底为 ¥${formatDecimal(summary.projectedMonthEndCny ?? 0, 0)}`,
        action: canManageBilling ? { kind: 'budget' } : null,
      });
    }
  }

  if (billCheck.kind === 'DIRECT' && billCheck.exceeds && primaryBill && billCheck.varianceRatio !== null) {
    const more = billCheck.varianceRatio > 0;
    items.push({
      key: 'bill-variance',
      severity: 'minor',
      title: `电费单电量比平台${more ? '多' : '少'} ${formatDecimal(Math.abs(billCheck.varianceRatio) * 100, 1)}%`,
      detail: `相差 ${formatSignedKwh(billCheck.varianceKwh ?? 0)}，超过 ±${formatDecimal(BILL_VARIANCE_ATTENTION_RATIO * 100, 0)}%`,
      action: { kind: 'inspect-bill', billId: primaryBill.id, label: '核对电费单' },
    });
  }

  if (billCheck.kind === 'ALLOCATION' && billCheck.meterExceedsBuilding && primaryBill) {
    items.push({
      key: 'bill-meter-exceeds',
      severity: 'major',
      title: '冷站电量高于整栋电费单电量',
      detail: '无法按电量占比分摊，需填写财务指定比例或核查冷站电表',
      action: { kind: 'inspect-bill', billId: primaryBill.id, label: '核对电费单' },
    });
  }

  if (anomalies && anomalies.invalid > 0) {
    items.push({
      key: 'reading-invalid',
      severity: 'minor',
      title: `${anomalies.invalid} 段电表读数已剔除`,
      detail: '清零、跳变或倒走的读数不计入电量，平台电费可能偏低',
      action: { kind: 'anomalies' },
    });
  }

  if (electricityReady && summary.pricingState === 'UNPRICED') {
    items.push({
      key: 'unpriced',
      severity: 'warning',
      title: '站点尚未配置分时电价',
      detail: `已计量 ${formatDecimal(summary.totalEnergyKWh ?? 0, 0)} kWh，无法折算估算电费`,
      action: null,
    });
  } else if (electricityReady && summary.pricingState === 'PARTIAL_UNPRICED') {
    items.push({
      key: 'unpriced',
      severity: 'warning',
      title: `${formatDecimal(summary.unpricedKWh, 0)} kWh 缺少分时电价`,
      detail: `已定价部分 ¥${formatDecimal(summary.pricedPortionCny, 0)}，整月估算电费暂不合计`,
      action: null,
    });
  }

  const drafts = monthBills.filter((bill) => bill.status === 'DRAFT');
  if (drafts.length > 0) {
    const first = drafts[0]!;
    items.push({
      key: 'bill-draft',
      severity: 'info',
      title: drafts.length > 1 ? `${drafts.length} 张电费单待确认归档` : '电费单待确认归档',
      detail: `抄表 ${first.readingStartDate.slice(5)} 至 ${first.readingEndDate.slice(5)}，归档后不可修改`,
      action: { kind: 'inspect-bill', billId: first.id, label: '核对并归档' },
    });
  } else if (isPast && monthBills.length === 0) {
    items.push({
      key: 'bill-missing',
      severity: 'info',
      title: '本月尚未录入供电局电费单',
      detail: '录入后才能核对平台电量与电费',
      action: canManageBilling ? { kind: 'create-bill' } : null,
    });
  }

  if (input.ratioChanges.length > 0) {
    const first = input.ratioChanges[0]!;
    items.push({
      key: 'ratio-change',
      severity: 'info',
      title:
        input.ratioChanges.length > 1
          ? `${input.ratioChanges.length} 块电表本月改用新变比`
          : '1 块电表本月改用新变比',
      detail: `${first.effectiveDay} 起 CT ${formatDecimal(first.ctRatio, 0)} · PT ${formatDecimal(first.ptRatio, 0)}，此后电量按新倍率计算`,
      action: { kind: 'config' },
    });
  }

  for (const year of input.yearsWithoutHolidays) {
    items.push({
      key: `holidays-${year}`,
      severity: 'info',
      title: `${year} 年节假日尚未设置`,
      detail: '未设置时法定节假日按工作日电价计算',
      action: { kind: 'config' },
    });
  }

  if (summary.budgetAmountCny === null && canManageBilling && summary.window.state !== 'PAST') {
    items.push({
      key: 'budget-missing',
      severity: 'info',
      title: '本月尚未设置电费预算',
      detail: '设置后可比较估算电费是否超支',
      action: { kind: 'budget' },
    });
  }

  return items.sort((left, right) => SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity]);
}

/** The status row: the worst severity among items that need handling, or normal. */
export function billingStatusTone(items: readonly AttentionItem[]): SeverityLevel | 'normal' {
  return items[0]?.severity ?? 'normal';
}
