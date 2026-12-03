import type { UtilityBill } from '@/api/generated/platformGateway.gen';
import type { BigNumber } from '@/components/hvac/page-skeleton';
import { formatDecimal } from '@/lib/operator-format';
import {
  BILL_VARIANCE_ATTENTION_RATIO,
  formatSignedDecimal,
  formatSignedKwh,
  type BillCheck,
  type ReadingAnomalySummary,
} from '../billing-check-model';
import { METER_SCOPE_LABEL, UTILITY_BILL_STATUS_LABEL, type MonthlyBudgetProgressSummary } from '../billing-model';

// The page's four big numbers: what the month costs against budget, what the utility bill asks, whether the
// two agree, and how many meter readings were thrown out on the way.

/** Share of the budget; past ten times the budget a percentage stops being readable, so it reads as a multiple. */
function budgetShareText(ratio: number): string {
  return ratio >= 10 ? `预算的 ${formatDecimal(ratio, 0)} 倍` : `${formatDecimal(ratio * 100, 1)}%`;
}

export function costMetric(summary: MonthlyBudgetProgressSummary, pending: boolean, errored: boolean): BigNumber {
  const state = summary.window.state;
  const label = state === 'PAST' ? '全月估算电费' : '预计全月估算电费';
  const value = state === 'PAST' ? summary.cumulativeEstimatedCny : summary.projectedMonthEndCny;
  const budget = summary.budgetAmountCny;
  const missingReason = pending
    ? '正在读取'
    : errored
      ? '无法读取冷站估算电费'
      : state === 'FUTURE'
        ? '该月尚未开始'
        : summary.pricingState === 'NO_DATA'
          ? '该月暂无冷站电表读数'
          : summary.pricingState === 'UNPRICED'
            ? '尚未配置分时电价'
            : summary.pricingState === 'PARTIAL_UNPRICED'
              ? `${formatDecimal(summary.unpricedKWh, 0)} kWh 缺少电价`
              : '已过天数不足一天';
  const exceeded = budget !== null && summary.cumulativeEstimatedCny !== null && summary.cumulativeEstimatedCny > budget;
  const projectedOver = budget !== null && value !== null && value > budget;
  const cumulative = state === 'CURRENT' && summary.cumulativeEstimatedCny !== null ? `累计 ¥${formatDecimal(summary.cumulativeEstimatedCny, 0)} · ` : '';
  return {
    key: 'cost',
    label,
    value: pending || errored || value === null ? null : formatDecimal(value, 2),
    unit: '元',
    missingReason,
    compare:
      budget === null
        ? `${cumulative}未设置预算`
        : `${cumulative}预算 ¥${formatDecimal(budget, 0)}${value !== null && budget > 0 ? ` · ${budgetShareText(value / budget)}` : ''}`,
    ...(exceeded ? { severity: 'major' as const } : projectedOver ? { severity: 'minor' as const } : {}),
  };
}

export function billMetric(bill: UtilityBill | null, count: number, pending: boolean, state: MonthlyBudgetProgressSummary['window']['state']): BigNumber {
  if (!bill) {
    return {
      key: 'bill',
      label: '供电局电费单应付',
      value: null,
      missingReason: pending ? '正在读取' : state === 'PAST' ? '本月尚未录入' : '月末抄表后录入',
    };
  }
  const extra = count > 1 ? ` · 共 ${count} 张` : '';
  return {
    key: 'bill',
    label: '供电局电费单应付',
    value: formatDecimal(bill.totalPayableCny, 2),
    unit: '元',
    compare: `${METER_SCOPE_LABEL[bill.meterScope]} · ${UTILITY_BILL_STATUS_LABEL[bill.status]}${extra}`,
  };
}

export function checkMetric(check: BillCheck): BigNumber {
  if (check.kind === 'ALLOCATION') {
    return {
      key: 'check',
      label: '冷站分摊比例',
      value: check.shareRatio === null ? null : formatDecimal(check.shareRatio * 100, 1),
      unit: '%',
      missingReason: check.meterExceedsBuilding ? '冷站电量高于整栋电量' : '缺少冷站电量',
      compare: check.financeOverride ? '财务指定比例' : '冷站电量 ÷ 整栋电量',
      ...(check.meterExceedsBuilding ? { severity: 'major' as const } : {}),
    };
  }
  if (check.kind === 'DIRECT') {
    return {
      key: 'check',
      label: '电量偏差（电费单 − 平台）',
      value: check.varianceRatio === null ? null : formatSignedDecimal(check.varianceRatio * 100, 1),
      unit: '%',
      missingReason: '同抄表周期缺少平台电量',
      compare: `${formatSignedKwh(check.varianceKwh ?? 0)} · 超过 ±${formatDecimal(BILL_VARIANCE_ATTENTION_RATIO * 100, 0)}% 需核对`,
      ...(check.exceeds ? { severity: 'minor' as const } : {}),
    };
  }
  return {
    key: 'check',
    label: '电量偏差（电费单 − 平台）',
    value: null,
    missingReason: check.kind === 'PENDING' ? '正在比对' : '没有电费单可比对',
  };
}

export function readingsMetric(
  anomalies: ReadingAnomalySummary | null,
  state: MonthlyBudgetProgressSummary['window']['state'],
  errored: boolean,
): BigNumber {
  return {
    key: 'readings',
    label: '剔除的电表读数',
    value: anomalies ? formatDecimal(anomalies.invalid, 0) : null,
    unit: '段',
    missingReason: state === 'FUTURE' ? '该月尚未开始' : errored ? '无法读取读数记录' : '正在读取',
    compare: anomalies ? (anomalies.joined > 0 ? `另有换表或翻转 ${anomalies.joined} 次已接续` : '清零、跳变、倒走') : undefined,
    ...(anomalies && anomalies.invalid > 0 ? { severity: 'minor' as const } : {}),
  };
}
