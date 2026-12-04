import { REASON_TEXT, type Measure } from '../savings/savings-model.ts';

// 节能 (PRODUCT.md 4.7): a measure goes 候选建议 → 已批准 → 执行中 → 已核实, and each tab reads its own owner.
// Candidates are what the optimization service proposes now; the other three are mv-service measures, split by
// their own status and by whether a verified day was published. Saved energy is only ever read from 已核实.

export const STAGES = ['candidates', 'approved', 'executing', 'verified'] as const;
export type Stage = (typeof STAGES)[number];
export type MeasureStage = Exclude<Stage, 'candidates'>;

export const STAGE_LABEL: Readonly<Record<Stage, string>> = {
  candidates: '候选建议',
  approved: '已批准',
  executing: '执行中',
  verified: '已核实',
};

/**
 * The tab a measure sits in. A published verified day makes it 已核实, ended or not; before that a planned measure
 * is 已批准 and an implemented one 执行中. A measure ended before any day was verified stays in 执行中, marked so.
 */
export function measureStage(measure: Pick<Measure, 'status' | 'totals'>): MeasureStage {
  if (measure.totals.days > 0) return 'verified';
  return measure.status === 'PLANNED' ? 'approved' : 'executing';
}

export function measuresIn<T extends Pick<Measure, 'status' | 'totals'>>(measures: readonly T[], stage: MeasureStage): T[] {
  return measures.filter((measure) => measureStage(measure) === stage);
}

export type CandidateStatus = 'open' | 'sent' | 'registered';

/**
 * Where a candidate stands against the measures: registered when a measure cites the command sent for it, sent
 * when a command went out but no measure cites it yet, otherwise still open.
 */
export function candidateStatus(
  commandId: string | null,
  measures: readonly Pick<Measure, 'id' | 'evidenceCommandId'>[],
): { readonly status: CandidateStatus; readonly measureId: string | null } {
  if (commandId === null) return { status: 'open', measureId: null };
  const cited = measures.find((measure) => measure.evidenceCommandId === commandId);
  return cited ? { status: 'registered', measureId: cited.id } : { status: 'sent', measureId: null };
}

export type StepKey = 'candidate' | 'approve' | 'execute' | 'verify';
export type StepState = 'done' | 'current' | 'todo';

export interface Step {
  readonly key: StepKey;
  readonly label: string;
  readonly state: StepState;
  /** When the step happened or is planned, an instant the page formats on the Site's clock. */
  readonly at: string | null;
  readonly note: string;
  readonly warning?: boolean;
}

const STEP_LABEL: Readonly<Record<StepKey, string>> = { candidate: '候选', approve: '批准', execute: '执行', verify: '核实' };

const step = (key: StepKey, state: StepState, note: string, at: string | null = null, warning?: boolean): Step =>
  ({ key, label: STEP_LABEL[key], state, at, note, ...(warning ? { warning } : {}) });

/** A candidate's four steps: proposed, then registered as a measure, the rest after registration. */
export function candidateSteps(candidate: {
  readonly proposedAt: string;
  readonly source: string;
  readonly status: CandidateStatus;
}): readonly Step[] {
  return [
    step('candidate', 'done', `${candidate.source}提出`, candidate.proposedAt),
    candidate.status === 'registered'
      ? step('approve', 'done', '已登记为措施')
      : step('approve', 'current', candidate.status === 'sent' ? '指令已下发，还没有登记为措施' : '登记为措施后进入「已批准」'),
    step('execute', 'todo', '在措施里确认实施时间'),
    step('verify', 'todo', '用实施前 14 天的数据算出对比基线，每天核实节电'),
  ];
}

/** A measure's four steps, read only from its own record. */
export function measureSteps(measure: Pick<Measure, 'status' | 'evidence' | 'evidenceCommandId' | 'createdAt' | 'plannedAt' | 'implementedAt' | 'endedAt' | 'baseline' | 'totals'>): readonly Step[] {
  const origin = measure.evidenceCommandId !== null ? '来自已执行的控制指令' : measure.evidence ? `依据：${measure.evidence}` : '人工提出';
  const execute = measure.implementedAt !== null
    ? step('execute', 'done', '确认实施', measure.implementedAt)
    : step('execute', 'current', '计划实施', measure.plannedAt);
  const ended = measure.status === 'ENDED';
  const verify = measure.implementedAt === null
    ? step('verify', 'todo', '确认实施后用此前 14 天的数据算出对比基线')
    : measure.totals.days > 0
      ? step('verify', ended ? 'done' : 'current', `已核实 ${measure.totals.days} 天${ended ? ' · 已结束' : ''}`, ended ? measure.endedAt : null)
      : ended
        ? step('verify', 'done', '已结束，没有核实结果', measure.endedAt, true)
        : measure.baseline && !measure.baseline.trusted
          ? step('verify', 'current', `对比基线不可靠：${measure.baseline.reason ? REASON_TEXT[measure.baseline.reason] : '检验未通过'}`, null, true)
          : step('verify', 'current', '实施满 24 小时的次日出第一天结果');
  return [
    step('candidate', 'done', origin),
    step('approve', 'done', '登记为措施', measure.createdAt),
    execute,
    verify,
  ];
}
