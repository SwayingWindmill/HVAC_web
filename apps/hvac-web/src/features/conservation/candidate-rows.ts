import { SETTLED, type CandidateCitation, type Command } from '@/features/control/command-api';
import {
  changesSupply,
  formatAuxiliaryCapabilityLabel,
  formatAuxiliaryLoopLabel,
  formatCelsius as celsius,
  type OptimizationAuxiliaryTarget,
  type OptimizationRecommendation,
} from '@/features/optimization/optimization-model';
import { formatKW } from '@/features/optimization/plant-change-model';
import { KIND_LABEL as STAGING_KIND_LABEL, type StagingCard } from '@/features/optimization/staging-model';
import type { Measure } from '@/features/savings/savings-model';
import { formatCompactTime, formatDecimal } from '@/lib/operator-format';
import type { BigNumber } from '@/components/hvac/page-skeleton';
import type { ControlSetting, ControlTarget } from '@/features/control/control-model';
import type { PlantChangeView } from '@/features/optimization/plant-change-model';
import type { ReadinessSummary } from '@/features/optimization/optimization-model';
import { candidateStatus, type CandidateState } from './conservation-model';

/** One row of 候选建议: a supply temperature change or one stop, as the optimization service proposed it. */
export interface CandidateRow {
  readonly id: string;
  readonly source: 'supply' | 'staging';
  readonly title: string;
  readonly subtitle?: string;
  readonly kind: string;
  readonly estimate: string;
  readonly proposedAt: string;
  readonly origin: string;
  readonly proposer: string;
  readonly command: Command | undefined;
  readonly state: CandidateState;
}

function clipText(value: string, maxRunes: number): string {
  const trimmed = value.trim();
  const chars = [...trimmed];
  return chars.length <= maxRunes ? trimmed : chars.slice(0, maxRunes).join('');
}

function stagingCommandFor(item: StagingCard, commands: readonly Command[], evaluatedAt: string | null): Command | undefined {
  return item.pointId && evaluatedAt
    ? commands.find((command) => command.pointId === item.pointId && (!SETTLED.has(command.status) || Date.parse(command.createdAt) >= Date.parse(evaluatedAt)))
    : undefined;
}

export function supplyCandidateCitation(recommendation: OptimizationRecommendation, timeZone: string): CandidateCitation {
  const proposed = formatCompactTime(recommendation.createdAt, timeZone);
  const title = `冷冻水供水温度 ${celsius(recommendation.baseline.supplyTempC)} → ${celsius(recommendation.candidate.supplyTempC)}`;
  return {
    source: 'SUPPLY_SETPOINT',
    referenceId: clipText(recommendation.id, 200),
    name: clipText(title, 100),
    kind: 'SETPOINT_RESET',
    description: clipText(`按 ${proposed} 的优化建议调整冷冻水供水温度，指令执行成功后自动生成`, 2000),
    evidence: clipText(`${proposed} 优化建议`, 200),
  };
}

export function auxiliaryCandidateCitation(
  recommendation: OptimizationRecommendation,
  aux: OptimizationAuxiliaryTarget,
  timeZone: string,
): CandidateCitation {
  const proposed = formatCompactTime(recommendation.createdAt, timeZone);
  const loopLabel = formatAuxiliaryLoopLabel(aux.loopKey);
  const capLabel = formatAuxiliaryCapabilityLabel(aux.capability);
  return {
    source: 'AUXILIARY_TARGET',
    referenceId: clipText(`${recommendation.id}:${aux.loopKey}`, 200),
    name: clipText(`${loopLabel} · ${capLabel}`, 100),
    kind: 'SETPOINT_RESET',
    description: clipText(`按 ${proposed} 的优化建议调整${loopLabel}（${capLabel}），指令执行成功后自动生成`, 2000),
    evidence: clipText(`${proposed} 辅机协同建议`, 200),
  };
}

export function stagingCandidateCitation(card: StagingCard, evaluatedAt: string | null, timeZone: string): CandidateCitation {
  const proposed = evaluatedAt ? formatCompactTime(evaluatedAt, timeZone) : '';
  return {
    source: 'STAGING_STOP',
    referenceId: clipText(card.id, 200),
    name: clipText(`停 ${card.assetName}`, 100),
    kind: 'CONTROL_SEQUENCE',
    description: clipText(`按 ${proposed || '当前'} 的减台评估停 ${card.assetName}，指令执行成功后自动生成`, 2000),
    evidence: clipText(proposed ? `${proposed} 减台评估` : '减台评估', 200),
  };
}

export function supplySetpoint(targets: readonly ControlTarget[]): { target: ControlTarget; setting: ControlSetting } | null {
  for (const target of targets) {
    const setting = target.settings.find((candidate) => candidate.capability === 'SET_CHILLED_WATER_TEMPERATURE_SETPOINT');
    if (setting) return { target, setting };
  }
  return null;
}

export function buildCandidateMetrics({
  changes,
  plantCop,
  shiftKWh,
  recommendation,
  supplyChange,
  readiness,
}: {
  readonly changes: PlantChangeView;
  readonly plantCop: number | null;
  readonly shiftKWh: number | null;
  readonly recommendation: OptimizationRecommendation | null;
  readonly supplyChange: boolean;
  readonly readiness: ReadinessSummary;
}): readonly BigNumber[] {
  return [
    {
      key: 'now',
      label: '冷站功率 · 现在',
      value: changes.nowKW === null ? null : formatKW(changes.nowKW),
      unit: 'kW',
      missingReason: '无法读取冷站总电表',
      compare: plantCop !== null ? `冷站能效 ${formatDecimal(plantCop, 2)}` : undefined,
    },
    {
      key: 'after',
      label: '全部采纳后 · 预计',
      value: changes.afterKW === null ? null : `约 ${formatKW(changes.afterKW)}`,
      unit: 'kW',
      missingReason: changes.savingKW > 0 ? '无法读取冷站总电表' : '没有能降功率的建议',
      compare: `按 ${changes.changeCount} 处改动估算`,
    },
    {
      key: 'saving',
      label: '可降功率 · 预计',
      value: changes.savingKW > 0 ? `−${formatKW(changes.savingKW)}` : null,
      unit: 'kW',
      missingReason: '没有能降功率的建议',
      compare: [
        shiftKWh !== null && changes.stopKW > 0 ? `停机本班约 ${formatDecimal(shiftKWh, 0)} kWh` : null,
        changes.supplyKW !== null && recommendation ? `调温日省 ${formatDecimal(recommendation.saving.energyKWhPerDay, 0)} kWh` : null,
      ].filter(Boolean).join(' · ') || undefined,
    },
    {
      key: 'readiness',
      label: '供水温度优化条件',
      value: `${readiness.readyCount} / ${readiness.totalCount}`,
      compare: recommendation && supplyChange
        ? `室温预计 ${celsius(recommendation.candidate.projectedZoneTempC)}，余量 ${celsius(recommendation.comfortMarginC)}`
        : '明细见下方',
    },
  ];
}

export function buildCandidateRows({
  recommendation,
  supply,
  setpoint,
  sent,
  measures,
  stagingCards,
  stagingEvaluatedAt,
  commands,
  timeZone,
}: {
  readonly recommendation: OptimizationRecommendation | null;
  readonly supply?: { readonly setting: ControlSetting } | null;
  readonly setpoint?: number | null;
  readonly sent: Command | undefined;
  readonly measures: readonly Measure[];
  readonly stagingCards: readonly StagingCard[];
  readonly stagingEvaluatedAt: string | null;
  readonly commands: readonly Command[];
  readonly timeZone: string;
}): readonly CandidateRow[] {
  const list: CandidateRow[] = [];
  if (recommendation && changesSupply(recommendation)) {
    const title = `冷冻水供水温度 ${celsius(recommendation.baseline.supplyTempC)} → ${celsius(recommendation.candidate.supplyTempC)}`;
    const proposed = formatCompactTime(recommendation.createdAt, timeZone);
    const stepHint = supply && setpoint !== null && setpoint !== undefined && Math.abs(setpoint - recommendation.candidate.supplyTempC) >= 0.05
      ? `按 ${formatDecimal(supply.setting.step, 1)} °C 步进实际下发 ${celsius(setpoint)}`
      : undefined;
    list.push({
      id: `supply:${recommendation.id}`,
      source: 'supply',
      title,
      ...(stepHint ? { subtitle: stepHint } : {}),
      kind: '供水温度',
      estimate: `日省约 ${formatDecimal(recommendation.saving.energyKWhPerDay, 0)} kWh`,
      proposedAt: recommendation.createdAt,
      origin: '优化计算',
      proposer: `优化计算 · ${proposed}`,
      command: sent,
      state: candidateStatus(sent, measures),
    });
  }
  for (const card of stagingCards) {
    const command = stagingCommandFor(card, commands, stagingEvaluatedAt);
    const proposed = stagingEvaluatedAt ? formatCompactTime(stagingEvaluatedAt, timeZone) : '';
    list.push({
      id: `staging:${card.id}`,
      source: 'staging',
      title: `停 ${card.assetName}`,
      kind: STAGING_KIND_LABEL[card.kind],
      estimate: `−${formatKW(card.savingKW)} kW`,
      proposedAt: stagingEvaluatedAt ?? '',
      origin: '减台评估',
      proposer: `减台评估 · ${proposed}`,
      command,
      state: candidateStatus(command, measures),
    });
  }
  return list;
}
