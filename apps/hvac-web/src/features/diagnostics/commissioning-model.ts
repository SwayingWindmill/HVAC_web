import { z } from 'zod';

export const COMMISSIONING_CHECK_CODES = [
  'METER_SLAVE_MISMATCH',
  'SUPPLY_RETURN_REVERSED',
  'ENERGY_COUNTER_STUCK',
  'WIRELESS_PROBE_DEGRADED',
] as const;

export const COMMISSIONING_STATUSES = ['PASS', 'WARN', 'FAIL', 'INSUFFICIENT_ACTIVITY'] as const;

export const commissioningCheckCodeSchema = z.enum(COMMISSIONING_CHECK_CODES);
export const commissioningStatusSchema = z.enum(COMMISSIONING_STATUSES);

export const commissioningFindingSchema = z.object({
  code: z.string(),
  severity: commissioningStatusSchema,
  subjectLabel: z.string(),
  peerLabel: z.string().optional(),
  locationHint: z.string().optional(),
  message: z.string(),
  action: z.string(),
  evidenceSummary: z.string().optional(),
  measuredValue: z.number().finite().optional(),
  peerCorrelation: z.number().finite().optional(),
  unit: z.string().optional(),
  pointCodes: z.array(z.string()).optional(),
});

export const commissioningCheckResultSchema = z.object({
  code: commissioningCheckCodeSchema,
  title: z.string(),
  status: commissioningStatusSchema,
  summary: z.string(),
  checkedCount: z.number().int().min(0),
  findings: z.array(commissioningFindingSchema),
});

export const commissioningInspectionSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  siteId: z.string().uuid(),
  windowFrom: z.string(),
  windowTo: z.string(),
  overallStatus: commissioningStatusSchema,
  checks: z.array(commissioningCheckResultSchema),
  createdBy: z.string().optional(),
  createdAt: z.string(),
});

export type CommissioningCheckCode = z.infer<typeof commissioningCheckCodeSchema>;
export type CommissioningStatus = z.infer<typeof commissioningStatusSchema>;
export type CommissioningFinding = z.infer<typeof commissioningFindingSchema>;
export type CommissioningCheckResult = z.infer<typeof commissioningCheckResultSchema>;
export type CommissioningInspection = z.infer<typeof commissioningInspectionSchema>;

const STATUS_RANK = new Map<CommissioningStatus, number>([
  ['FAIL', 0],
  ['WARN', 1],
  ['INSUFFICIENT_ACTIVITY', 2],
  ['PASS', 3],
]);

export interface CommissioningStatusMeta {
  readonly label: string;
  readonly cliTag: string;
  readonly summary: string;
}

export const COMMISSIONING_STATUS_META: Record<CommissioningStatus, CommissioningStatusMeta> = {
  PASS: { label: '通过', cliTag: '[通过]', summary: '近 24 小时四项核验未发现接线或传感器异常' },
  WARN: { label: '需注意', cliTag: '[需注意]', summary: '存在待复核的读数或电量偏差，请按提示排查' },
  FAIL: { label: '异常', cliTag: '[异常]', summary: '发现接线错配、探头倒置或通信中断，请尽快到场核对' },
  INSUFFICIENT_ACTIVITY: { label: '数据不足', cliTag: '[数据不足]', summary: '近 24 小时设备运行变化不足，暂无法完成全部核验' },
};

export const COMMISSIONING_CHECK_TITLE: Record<CommissioningCheckCode, string> = {
  METER_SLAVE_MISMATCH: '电表与机组接线核对',
  SUPPLY_RETURN_REVERSED: '供回水温度探头核对',
  ENERGY_COUNTER_STUCK: '电表累计电量与功率积分核对',
  WIRELESS_PROBE_DEGRADED: '无线与室温探头健康核对',
};

const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;
const RAW_CODE_PATTERN = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/gu;

const CODE_GLOSSARY = new Map<string, string>([
  ['METER_SLAVE_MISMATCH', '电表接线错配'],
  ['SUPPLY_RETURN_REVERSED', '供回水温度接反'],
  ['ENERGY_COUNTER_STUCK', '累计电量异常'],
  ['COUNTER_FROZEN', '累计电量冻结'],
  ['COUNTER_RATIO_SUSPECT', '电量倍率可疑'],
  ['WIRELESS_PROBE_DEGRADED', '无线探头异常'],
  ['PROBE_DROPOUT', '探头断报'],
  ['PROBE_SENTINEL', '异常占位值'],
  ['PROBE_FLATLINE', '读数恒定卡死'],
  ['PROBE_LOW_BATTERY', '探头电量偏低'],
  ['INSUFFICIENT_ACTIVITY', '数据不足'],
  ['RUN_STATE', '启停状态'],
  ['ACTIVE_POWER', '有功功率'],
  ['ZONE_TEMP', '室内温度'],
]);

/** Removes raw UUIDs and known machine codes before text reaches operator-facing UI or CLI output. */
export function toPlainOperatorText(raw: string): string {
  const withoutUuid = raw.replace(UUID_PATTERN, '对应设备');
  return withoutUuid.replace(RAW_CODE_PATTERN, (token: string) => CODE_GLOSSARY.get(token) ?? '系统项');
}

export function statusRank(status: CommissioningStatus): number {
  return STATUS_RANK.get(status) ?? 99;
}

export function statusMeta(status: CommissioningStatus): CommissioningStatusMeta {
  return COMMISSIONING_STATUS_META[status];
}

export function checkDisplayTitle(check: Pick<CommissioningCheckResult, 'code' | 'title'>): string {
  const cleaned = toPlainOperatorText(check.title).trim();
  return cleaned.length > 0 ? cleaned : COMMISSIONING_CHECK_TITLE[check.code];
}

/** Sorts checks so FAIL comes first, followed by WARN, INSUFFICIENT_ACTIVITY, and PASS. */
export function sortCommissioningChecks(
  checks: readonly CommissioningCheckResult[],
): CommissioningCheckResult[] {
  return [...checks].sort((a, b) => statusRank(a.status) - statusRank(b.status));
}

export function parseCommissioningInspection(payload: unknown): CommissioningInspection {
  return commissioningInspectionSchema.parse(payload);
}

export interface CommissioningSummary {
  readonly overallStatus: CommissioningStatus;
  readonly overallLabel: string;
  readonly failCount: number;
  readonly warnCount: number;
  readonly insufficientCount: number;
  readonly passCount: number;
  readonly findingCount: number;
  readonly headline: string;
}

export function commissioningSummary(inspection: CommissioningInspection): CommissioningSummary {
  let failCount = 0;
  let warnCount = 0;
  let insufficientCount = 0;
  let passCount = 0;
  let findingCount = 0;
  for (const check of inspection.checks) {
    findingCount += check.findings.length;
    switch (check.status) {
      case 'FAIL':
        failCount += 1;
        break;
      case 'WARN':
        warnCount += 1;
        break;
      case 'INSUFFICIENT_ACTIVITY':
        insufficientCount += 1;
        break;
      case 'PASS':
        passCount += 1;
        break;
    }
  }
  const meta = statusMeta(inspection.overallStatus);
  let headline = meta.summary;
  if (failCount > 0 && warnCount > 0) {
    headline = `共 ${failCount} 项异常、${warnCount} 项需注意，共发现 ${findingCount} 条待排查问题`;
  } else if (failCount > 0) {
    headline = `共 ${failCount} 项异常，发现 ${findingCount} 条待排查问题`;
  } else if (warnCount > 0) {
    headline = `共 ${warnCount} 项需注意，共发现 ${findingCount} 条待复核提示`;
  } else if (passCount > 0) {
    headline = insufficientCount > 0
      ? `已完成 ${passCount} 项核验均通过，另有 ${insufficientCount} 项因数据不足暂缓`
      : `全部 ${passCount} 项核验均已通过`;
  }
  return {
    overallStatus: inspection.overallStatus,
    overallLabel: meta.label,
    failCount,
    warnCount,
    insufficientCount,
    passCount,
    findingCount,
    headline,
  };
}

/** Formats an inspection time window into a concise Chinese range label. */
export function formatCommissioningWindowLabel(windowFrom: string, windowTo: string): string {
  const fromMs = Date.parse(windowFrom);
  const toMs = Date.parse(windowTo);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) {
    return '体检时段';
  }
  const totalMinutes = Math.round((toMs - fromMs) / 60_000);
  if (totalMinutes % 1440 === 0) {
    const days = totalMinutes / 1440;
    return days === 1 ? '最近 24 小时' : `最近 ${days} 天`;
  }
  if (totalMinutes % 60 === 0) {
    return `最近 ${totalMinutes / 60} 小时`;
  }
  const hours = totalMinutes / 60;
  return hours >= 1 ? `最近 ${Number(hours.toFixed(1))} 小时` : `最近 ${totalMinutes} 分钟`;
}

/** Formats a commissioning inspection into a plain-Chinese field troubleshooting checklist. */
export function formatCommissioningChecklist(inspection: CommissioningInspection): string {
  const summary = commissioningSummary(inspection);
  const lines: string[] = [
    `站点调试体检报告  ${statusMeta(inspection.overallStatus).cliTag} ${summary.overallLabel}`,
    `检查时段：${inspection.windowFrom} 至 ${inspection.windowTo}`,
    `总体结论：${summary.headline}`,
    '',
  ];
  const ordered = sortCommissioningChecks(inspection.checks);
  ordered.forEach((check, index) => {
    const tag = statusMeta(check.status).cliTag;
    lines.push(`${index + 1}. ${tag} ${checkDisplayTitle(check)}`);
    lines.push(`   ${toPlainOperatorText(check.summary)}`);
    check.findings.forEach((finding, fIndex) => {
      const fTag = statusMeta(finding.severity).cliTag;
      lines.push(`   (${fIndex + 1}) ${fTag} ${toPlainOperatorText(finding.subjectLabel)}${finding.peerLabel ? ` ↔ ${toPlainOperatorText(finding.peerLabel)}` : ''}`);
      lines.push(`       现象：${toPlainOperatorText(finding.message)}`);
      if (finding.locationHint) {
        lines.push(`       位置：${toPlainOperatorText(finding.locationHint)}`);
      }
      lines.push(`       建议：${toPlainOperatorText(finding.action)}`);
    });
    lines.push('');
  });
  return lines.join('\n').trimEnd();
}
