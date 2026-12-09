import { SETTLED, type CommandStatus } from '../control/control-constants.ts';
import { REASON_TEXT, type Measure, type MeasureKind } from '../savings/savings-model.ts';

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

/** The command that carried a candidate out, as much of it as the candidate's status needs. */
export interface CandidateCommand {
  readonly commandId: string;
  readonly status: CommandStatus;
  readonly transitions: readonly { readonly toStatus: CommandStatus; readonly occurredAt: string }[];
  readonly updatedAt: string;
}

/**
 * Where a candidate stands, in the order it moves: not sent, being sent, not carried out, carried out and
 * becoming a measure, then the measure's own stage. A candidate becomes a measure only once its command succeeded.
 */
export type CandidateStatus = 'open' | 'sending' | 'unknown' | 'failed' | 'executed' | 'approved' | 'verifying' | 'verified';

export interface CandidateState {
  readonly status: CandidateStatus;
  /** The measure the candidate is verified in: the one citing its command, or the plant measure it joined. */
  readonly measureId: string | null;
  readonly measureName: string | null;
  /** True when the candidate joined a plant measure already being verified instead of getting its own. */
  readonly merged: boolean;
  /** When the command took effect; the measure counts as implemented from then. */
  readonly executedAt: string | null;
}

type CandidateMeasure = Pick<Measure, 'id' | 'name' | 'evidenceCommandId' | 'boundaryDeviceId' | 'status' | 'implementedAt' | 'endedAt' | 'totals'>;

/** When a command succeeded, or null while it has not. */
export function executedAt(command: CandidateCommand | undefined): string | null {
  if (command?.status !== 'SUCCEEDED') return null;
  for (let index = command.transitions.length - 1; index >= 0; index -= 1) {
    if (command.transitions[index].toStatus === 'SUCCEEDED') return command.transitions[index].occurredAt;
  }
  return command.updatedAt;
}

const reportingAt = (measure: CandidateMeasure, at: number) =>
  measure.implementedAt !== null && Date.parse(measure.implementedAt) <= at && (measure.endedAt === null || Date.parse(measure.endedAt) > at);

/**
 * A candidate's status against its command and the Site's measures. An executed command is verified in the measure
 * that cites it; failing that, in a plant-meter measure already reporting when it took effect, since the plant meter
 * holds every change and a second measure on it would count the same energy twice (ADR 0021).
 */
export function candidateStatus(command: CandidateCommand | undefined, measures: readonly CandidateMeasure[]): CandidateState {
  const none = { measureId: null, measureName: null, merged: false, executedAt: null };
  if (command === undefined) return { status: 'open', ...none };
  if (command.status === 'OUTCOME_UNKNOWN') return { status: 'unknown', ...none };
  if (!SETTLED.has(command.status)) return { status: 'sending', ...none };
  const at = executedAt(command);
  if (at === null) return { status: 'failed', ...none };
  const cited = measures.find((measure) => measure.evidenceCommandId === command.commandId);
  const joined = cited ?? measures.find((measure) => measure.boundaryDeviceId === null && reportingAt(measure, Date.parse(at)));
  if (!joined) return { status: 'executed', ...none, executedAt: at };
  return {
    status: joined.status === 'PLANNED' ? 'approved' : joined.totals.days > 0 ? 'verified' : 'verifying',
    measureId: joined.id,
    measureName: joined.name,
    merged: cited === undefined,
    executedAt: at,
  };
}

/** The status in plain words; an executed candidate waits on someone who may manage savings to open the page. */
export function candidateStatusLabel(status: CandidateStatus, canManage: boolean): string {
  switch (status) {
    case 'open': return '待处理';
    case 'sending': return '正在下发';
    case 'unknown': return '执行结果待确认';
    case 'failed': return '没有执行成功';
    case 'executed': return canManage ? '正在开始核实' : '已执行 · 等管理员开始核实';
    case 'approved': return '已执行 · 还没开始核实';
    case 'verifying': return '核实中';
    case 'verified': return '已核实';
  }
}

/** The measure an executed candidate becomes, before the page adds its command and the time it took effect. */
export interface CandidateMeasureDraft {
  readonly name: string;
  readonly kind: MeasureKind;
  readonly description: string;
  readonly evidence: string;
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

/** A candidate's four steps: proposed, made a measure once its command succeeded, carried out, then verified. */
export function candidateSteps(candidate: {
  readonly proposedAt: string;
  readonly source: string;
  readonly state: CandidateState;
  readonly canManage: boolean;
}): readonly Step[] {
  const { status, measureName, merged, executedAt: at } = candidate.state;
  const proposed = step('candidate', 'done', `${candidate.source}提出`, candidate.proposedAt);
  const execute = at !== null ? step('execute', 'done', '指令执行成功，从这一刻算实施', at) : step('execute', 'todo', '指令执行成功即算实施');
  const verify = step('verify', 'todo', '用执行前 14 天的数据算出对比基线，每天核实节电');
  switch (status) {
    case 'open':
      return [proposed, step('approve', 'current', '确认下发，指令执行成功后自动生成措施'), execute, verify];
    case 'sending':
      return [proposed, step('approve', 'current', '指令正在下发'), execute, verify];
    case 'unknown':
      return [proposed, step('approve', 'current', '不确定指令是否生效，请在运行控制里核对', null, true), execute, verify];
    case 'failed':
      return [proposed, step('approve', 'current', '指令没有执行成功，不生成措施', null, true), execute, verify];
    case 'executed':
      return [proposed, step('approve', 'current', candidate.canManage ? '正在自动生成措施' : '有节能项目管理权限的人打开本页后自动生成措施'), execute, verify];
  }
  const approved = step('approve', 'done', merged ? `并入正在核实的「${measureName}」` : '已自动生成措施');
  if (status === 'approved') return [proposed, approved, execute, step('verify', 'current', '还没开始核实，请在措施里确认实施', null, true)];
  return [proposed, approved, execute, step('verify', 'current', status === 'verified' ? '已出核实结果' : '实施满 24 小时的次日出第一天结果')];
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
    step('approve', 'done', measure.evidenceCommandId !== null ? '生成措施' : '登记为措施', measure.createdAt),
    execute,
    verify,
  ];
}
