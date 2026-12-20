import { queryOptions } from '@tanstack/react-query';
import { z } from 'zod';
import { gatewayPath, gatewayRequest, valueOf } from '@/api/gateway-client';
import { intelligencePaths } from '@/api/generated/platformGateway.gen';
import { parseBypassMixingDetail, type BypassMixingDetail, type Finding, type OperatingGates, type RuleRevision } from './diagnostics-model';
import { parseCommissioningInspection, type CommissioningInspection } from './commissioning-model';

const findingSchema: z.ZodType<Finding> = z.object({
  id: z.string(),
  assetId: z.string(),
  findingType: z.string(),
  evaluationFrom: z.string(),
  evaluationTo: z.string(),
  observedValue: z.number(),
  thresholdValue: z.number(),
  valueUnit: z.string(),
  confidence: z.number(),
  createdAt: z.string(),
  diagnosticDetail: z.record(z.string(), z.unknown()).nullable().optional(),
});

const findingsResponseSchema = z.object({ items: z.array(findingSchema) });

export const diagnosticsKeys = {
  findings: (siteId: string) => ['fdd', siteId, 'findings'] as const,
  rule: (siteId: string) => ['fdd', siteId, 'rules', 'low-delta-t'] as const,
  commissioning: (siteId: string) => ['fdd', siteId, 'commissioning', 'latest'] as const,
};

const UNAVAILABLE = '诊断服务暂时不可用';

/** The Site's most recent findings, newest evaluation first. */
export function siteFindingsQuery(siteId: string) {
  return queryOptions({
    queryKey: diagnosticsKeys.findings(siteId),
    queryFn: async ({ signal }): Promise<Finding[]> => valueOf(
      await gatewayRequest(`${gatewayPath(intelligencePaths.siteFddFindings, { siteId })}?limit=100`, {
        signal,
        parse: (payload) => findingsResponseSchema.parse(payload).items,
      }),
      { unavailable: UNAVAILABLE },
    ),
    retry: false,
  });
}

/** The low-delta-T rule revision FDD evaluates now, as its owner holds it. */
export function lowDeltaTRuleQuery(siteId: string) {
  return queryOptions({
    queryKey: diagnosticsKeys.rule(siteId),
    queryFn: async ({ signal }): Promise<RuleRevision> => valueOf(
      await gatewayRequest<RuleRevision>(gatewayPath(intelligencePaths.siteFddLowDeltaTRule, { siteId }), { signal }),
      { unavailable: '诊断规则暂不可用', refused: () => '诊断规则暂不可用' },
    ),
    retry: false,
  });
}

/** How much of the window the plant operated and how much of that was low. */
export interface EvaluationWindow {
  readonly minutes: number;
  readonly operatingMinutes: number;
  readonly lowMinutes: number;
  readonly operatingShare: number;
  readonly lowShare: number;
}

type Outcome<Status extends string> = { readonly status: Status; readonly observedValue: number; readonly rule: RuleRevision; readonly window: EvaluationWindow };

export type EvaluationOutcome =
  | Outcome<'CLEAR'>
  // The plant did not operate for enough of the window; FDD does not judge its delta-T.
  | Outcome<'NOT_OPERATING'>
  // The condition already has a finding from the last day; it is still there, not new.
  | (Outcome<'ONGOING'> & { readonly finding: Finding })
  | (Outcome<'FINDING'> & { readonly finding: Finding });

type EvaluationPayload =
  | { status: 'CLEAR' | 'NOT_OPERATING'; deltaTC: number; rule: RuleRevision; window: EvaluationWindow }
  | { status: 'ONGOING' | 'FINDING'; deltaTC: number; rule: RuleRevision; window: EvaluationWindow; finding: Finding };

/** Diagnoses the loop now; FDD reads its last window under the rule revision in effect. */
export async function evaluateRule(
  siteId: string,
  csrfToken: string,
  target: { readonly deviceId: string; readonly assetId: string },
): Promise<EvaluationOutcome> {
  const payload = valueOf(
    await gatewayRequest<EvaluationPayload>(gatewayPath(intelligencePaths.siteFddLowDeltaT, { siteId }), {
      method: 'POST', csrfToken, body: { assetId: target.assetId, deviceId: target.deviceId },
    }),
    {
      unavailable: UNAVAILABLE,
      // The owner declines, among other reasons, when the window holds no good readings.
      refused: (problem) => problem.status === 502
        ? '诊断未完成：诊断窗口内缺少可用的供回水温度，或诊断规则暂不可用'
        : problem.detail ?? UNAVAILABLE,
    },
  );
  switch (payload.status) {
    case 'CLEAR':
    case 'NOT_OPERATING':
      return { status: payload.status, observedValue: payload.deltaTC, rule: payload.rule, window: payload.window };
    case 'ONGOING':
    case 'FINDING':
      return { status: payload.status, observedValue: payload.deltaTC, rule: payload.rule, window: payload.window, finding: payload.finding };
  }
}

export interface BypassMixingParameters {
  readonly minimumBypassRatio: number;
  readonly minimumMixingSpreadK: number;
  readonly minimumEvapReturnSpreadK: number;
  readonly valveRetrofitCostCny: number;
  readonly annualOperatingHours: number;
  readonly electricityRateCnyPerKwh: number;
  readonly sensorAccuracyK: number;
}

export interface BypassMixingRuleRevision {
  readonly revisionId: string;
  readonly revision: number;
  readonly windowMinutes: number;
  readonly operatingGates: OperatingGates;
  readonly parameters: BypassMixingParameters;
  readonly effectiveFrom?: string;
}

type BypassMixingBase = {
  readonly reason?: string;
  readonly rule: BypassMixingRuleRevision;
  readonly window: EvaluationWindow;
  readonly unisolatedBranchCount: number;
  readonly detail: BypassMixingDetail | null;
};

export type BypassMixingOutcome =
  | (BypassMixingBase & { readonly status: 'CLEAR' | 'NOT_OPERATING' | 'NOT_APPLICABLE' })
  | (BypassMixingBase & { readonly status: 'ONGOING' | 'FINDING'; readonly finding: Finding });

const operatingGatesSchema: z.ZodType<OperatingGates> = z.object({
  minimumOperatingShare: z.number(),
  minimumLowShare: z.number(),
  temperatureHoldMinutes: z.number(),
  gateHoldMinutes: z.number(),
  chillerRunning: z.object({ minimumRatedPowerFraction: z.number() }).optional(),
  loadRatio: z.object({ minimum: z.number() }).optional(),
  chilledWaterPumpRunning: z.record(z.string(), z.never()).optional(),
});

const bypassMixingParametersSchema: z.ZodType<BypassMixingParameters> = z.object({
  minimumBypassRatio: z.number(),
  minimumMixingSpreadK: z.number(),
  minimumEvapReturnSpreadK: z.number(),
  valveRetrofitCostCny: z.number(),
  annualOperatingHours: z.number(),
  electricityRateCnyPerKwh: z.number(),
  sensorAccuracyK: z.number(),
});

const evaluationWindowSchema: z.ZodType<EvaluationWindow> = z.object({
  minutes: z.number(),
  operatingMinutes: z.number(),
  lowMinutes: z.number(),
  operatingShare: z.number(),
  lowShare: z.number(),
});

const bypassMixingRawSchema = z.object({
  status: z.enum(['FINDING', 'ONGOING', 'CLEAR', 'NOT_OPERATING', 'NOT_APPLICABLE']),
  reason: z.string().optional(),
  rule: z.object({
    revisionId: z.string(),
    revision: z.number(),
    windowMinutes: z.number(),
    operatingGates: operatingGatesSchema,
    parameters: bypassMixingParametersSchema,
    effectiveFrom: z.string().optional(),
  }),
  window: evaluationWindowSchema,
  unisolatedBranchCount: z.number(),
  detail: z.unknown().nullable().optional(),
  finding: findingSchema.nullable().optional(),
});

function parseBypassMixingOutcome(payload: unknown): BypassMixingOutcome {
  const parsed = bypassMixingRawSchema.parse(payload);
  const detail = parseBypassMixingDetail(parsed.detail ?? null);
  const base: BypassMixingBase = {
    ...(parsed.reason !== undefined ? { reason: parsed.reason } : {}),
    rule: parsed.rule,
    window: parsed.window,
    unisolatedBranchCount: parsed.unisolatedBranchCount,
    detail,
  };
  if (parsed.status === 'FINDING' || parsed.status === 'ONGOING') {
    if (!parsed.finding) {
      throw new Error('bypass mixing outcome missing finding');
    }
    return { ...base, status: parsed.status, finding: parsed.finding };
  }
  return { ...base, status: parsed.status };
}

/** Evaluates stopped-branch bypass mixing for the Site under its rule in effect (or built-in defaults). */
export async function evaluateBypassMixing(siteId: string, csrfToken: string): Promise<BypassMixingOutcome> {
  return valueOf(
    await gatewayRequest(gatewayPath(intelligencePaths.siteFddBypassMixing, { siteId }), {
      method: 'POST',
      csrfToken,
      body: {},
      parse: parseBypassMixingOutcome,
    }),
    {
      unavailable: UNAVAILABLE,
      refused: (problem) => {
        if (problem.status === 403) return '当前账号无权执行停机支路旁通混水诊断';
        if (problem.status === 422 || problem.status === 502) {
          return '诊断未完成：当前站点暂不满足评估条件，或诊断服务暂时异常';
        }
        return UNAVAILABLE;
      },
    },
  );
}

/** Reads the most recent commissioning inspection for the Site, returning null when none exists yet. */
export function commissioningLatestQuery(siteId: string) {
  return queryOptions({
    queryKey: diagnosticsKeys.commissioning(siteId),
    queryFn: async ({ signal }): Promise<CommissioningInspection | null> => {
      const result = await gatewayRequest(gatewayPath(intelligencePaths.siteCommissioningLatest, { siteId }), {
        signal,
        parse: parseCommissioningInspection,
      });
      if (result.kind === 'notPublished' || (result.kind === 'refused' && result.problem.status === 404)) {
        return null;
      }
      return valueOf(result, { unavailable: '调试体检服务暂时不可用' });
    },
    retry: false,
  });
}

/** Runs a fresh 24-hour commissioning inspection for the Site and persists its report. */
export async function runCommissioningInspection(siteId: string, csrfToken: string): Promise<CommissioningInspection> {
  return valueOf(
    await gatewayRequest(gatewayPath(intelligencePaths.siteCommissioningInspect, { siteId }), {
      method: 'POST',
      csrfToken,
      body: {},
      parse: parseCommissioningInspection,
    }),
    {
      unavailable: '调试体检服务暂时不可用',
      refused: (problem) => problem.detail ?? '调试体检未完成，请稍后重试',
    },
  );
}
