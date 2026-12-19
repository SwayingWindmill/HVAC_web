import { queryOptions } from '@tanstack/react-query';
import { failureStatus, gatewayPath, gatewayRequest, ROUTE_MISSING_MESSAGE, type GatewayRequest, type StepUpFailureReason } from '@/api/gateway-client';
import { commandPaths } from '@/api/generated/platformGateway.gen';
import { controlErrorMessage } from './control-errors';
import { SETTLED, WITHDRAWABLE, type CommandStatus } from './control-constants';

// Command governance through the Platform Gateway: an operator asks, the owner assesses the risk,
// approvals are collected when the policy needs them, and an unknown outcome is reconciled by a person.

export { SETTLED, WITHDRAWABLE, type CommandStatus };
export type CommandRisk = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type CommandApprovalPolicy = 'NONE' | 'SINGLE_APPROVER' | 'TWO_PERSON';
export type CommandPriorityTier = 'SAFETY_INTERLOCK' | 'MANUAL_OVERRIDE' | 'PROTECTION_RULE' | 'AI_OPTIMIZATION' | 'SCHEDULE';
export type CommandSource = 'SAFETY_INTERLOCK' | 'OPERATOR' | 'PROTECTION_RULE' | 'OPTIMIZATION' | 'SCHEDULE';
export type ReconciledOutcome = 'APPLIED' | 'NOT_APPLIED';

export interface CommandTransition {
  readonly fromStatus?: CommandStatus;
  readonly toStatus: CommandStatus;
  readonly reason: string;
  readonly actorType: 'PRINCIPAL' | 'WORKLOAD';
  readonly occurredAt: string;
  readonly version: number;
}

export interface Command {
  readonly commandId: string;
  readonly siteId: string;
  readonly deviceId: string;
  readonly pointId: string;
  readonly capability: string;
  readonly status: CommandStatus;
  readonly risk: CommandRisk;
  readonly priorityTier?: CommandPriorityTier;
  readonly commandSource?: CommandSource;
  readonly approvalPolicy: CommandApprovalPolicy;
  readonly approvalCount: number;
  readonly requiredApprovalCount: number;
  readonly parameters: Readonly<Record<string, number>>;
  readonly transitions: readonly CommandTransition[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export class CommandRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
    readonly reason?: StepUpFailureReason,
  ) {
    super(message);
  }
}

async function send<T>(path: string, request: GatewayRequest<T> = {}): Promise<T> {
  const result = await gatewayRequest<T>(path, request);
  if (result.kind === 'ok') return result.value;
  if (result.kind === 'routeMissing') throw new CommandRequestError(result.status, undefined, ROUTE_MISSING_MESSAGE);
  const code = result.kind === 'unavailable' ? undefined : result.problem.code;
  const reason = result.kind === 'unavailable' ? undefined : result.problem.reason;
  const title = result.kind === 'unavailable' ? undefined : result.problem.title;
  throw new CommandRequestError(failureStatus(result), code, controlErrorMessage(code, result.kind === 'unavailable' ? '指令服务暂时不可用，请稍后再试' : '指令没有被接受，请刷新后再试', title), reason);
}

const idempotencyKey = () => `command-${crypto.randomUUID()}`;

export async function listCommands(siteId: string, signal?: AbortSignal): Promise<Command[]> {
  const query = new URLSearchParams({ siteId, limit: '50' });
  const body = await send<{ data: Command[] }>(`${commandPaths.collection}?${query.toString()}`, { signal });
  return body.data;
}

export type CandidateCitationSource =
  | 'SUPPLY_SETPOINT'
  | 'AUXILIARY_TARGET'
  | 'STAGING_STOP'
  | 'AUTO_CONTROL'
  | 'DEMAND_SHAVING';

export type CandidateMeasureKind =
  | 'SETPOINT_RESET'
  | 'CONTROL_SEQUENCE'
  | 'EQUIPMENT_RETROFIT'
  | 'OPERATING_SCHEDULE'
  | 'OTHER';

export interface CandidateCitation {
  readonly source: CandidateCitationSource;
  readonly referenceId: string;
  readonly name: string;
  readonly kind: CandidateMeasureKind;
  readonly description?: string;
  readonly evidence?: string;
  readonly boundaryDeviceId?: string;
}

export interface CommandInput {
  readonly assetId: string;
  readonly commandPointId: string;
  readonly parameters: Readonly<Record<string, number>>;
  /** The authenticator's 6-digit code; the Gateway requires it for high and critical risk. */
  readonly verificationCode?: string;
  /** Optional optimization/staging source so mv-service adopts the executed command automatically. */
  readonly candidateCitation?: CandidateCitation;
}

export function createCommand(input: CommandInput, csrfToken: string): Promise<Command> {
  return send<Command>(commandPaths.collection, { method: 'POST', csrfToken, idempotencyKey: idempotencyKey(), body: input });
}

export function approveCommand(commandId: string, csrfToken: string): Promise<Command> {
  return send<Command>(gatewayPath(commandPaths.approve, { commandId }), { method: 'POST', csrfToken, idempotencyKey: idempotencyKey(), body: {} });
}

/** Withdraws a command that is still waiting for approval or queued. */
export function cancelCommand(commandId: string, reason: string | undefined, csrfToken: string): Promise<Command> {
  return send<Command>(gatewayPath(commandPaths.cancel, { commandId }), {
    method: 'POST',
    csrfToken,
    idempotencyKey: idempotencyKey(),
    body: reason ? { reason: reason.slice(0, 256) } : {},
  });
}

export function reconcileCommand(commandId: string, outcome: ReconciledOutcome, csrfToken: string): Promise<Command> {
  return send<Command>(gatewayPath(commandPaths.reconcile, { commandId }), { method: 'POST', csrfToken, idempotencyKey: idempotencyKey(), body: { outcome } });
}

export const commandKeys = {
  site: (siteId: string) => ['commands', siteId] as const,
};

/** A Site's newest Commands; followed on a short interval while any is still moving. */
export function siteCommandsQuery(siteId: string) {
  return queryOptions({
    queryKey: commandKeys.site(siteId),
    queryFn: ({ signal }) => listCommands(siteId, signal),
    retry: false,
    refetchInterval: (query) => (query.state.data?.some((command) => !SETTLED.has(command.status)) ? 3_000 : 30_000),
  });
}
