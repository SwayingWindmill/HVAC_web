import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { implementMeasure, registerMeasure, savingsKeys, SavingsRequestError } from '@/features/savings/query';
import type { CandidateMeasureDraft } from './conservation-model';

/** A candidate whose command succeeded and that no measure verifies yet. */
export interface ExecutedCandidate {
  readonly commandId: string;
  readonly executedAt: string;
  readonly draft: CandidateMeasureDraft;
}

/**
 * Turns each executed candidate into a measure on the plant meter, implemented when its command took effect, so its
 * baseline is fitted on the fourteen days before and verification starts without anyone registering it. One at a
 * time, oldest first, each after the measures were read again: a later change joins the plant measure the earlier
 * one started instead of overlapping it. mv-service refuses a second measure on the same command, so two open pages
 * make one measure. Answers, by command, why a candidate could not be made a measure.
 */
export function useAdoptExecutedCandidates({ siteId, csrfToken, enabled, candidates }: {
  readonly siteId: string;
  readonly csrfToken: string;
  /** Only with savings.manage, and only once the Site's measures were read, so a joined candidate is never adopted. */
  readonly enabled: boolean;
  readonly candidates: readonly ExecutedCandidate[];
}): ReadonlyMap<string, string> {
  const queryClient = useQueryClient();
  const tried = useRef(new Set<string>());
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<ReadonlyMap<string, string>>(new Map());

  const next = enabled && !busy
    ? [...candidates].sort((one, other) => Date.parse(one.executedAt) - Date.parse(other.executedAt)).find((candidate) => !tried.current.has(candidate.commandId))
    : undefined;

  useEffect(() => {
    if (!next || tried.current.has(next.commandId)) return;
    tried.current.add(next.commandId);
    setBusy(true);
    const adopt = async () => {
      try {
        const measure = await registerMeasure(siteId, csrfToken, {
          ...next.draft,
          plannedAt: next.executedAt,
          evidenceCommandId: next.commandId,
        });
        await implementMeasure(siteId, measure.id, csrfToken, next.executedAt);
      } catch (error) {
        if (error instanceof SavingsRequestError && error.code === 'SAVINGS_COMMAND_CITED') return;
        const message = error instanceof Error ? error.message : '节能统计服务暂时不可用';
        setProblems((previous) => new Map(previous).set(next.commandId, message));
      }
    };
    void adopt()
      .then(() => queryClient.invalidateQueries({ queryKey: savingsKeys.all(siteId) }))
      .finally(() => setBusy(false));
  }, [next, siteId, csrfToken, queryClient]);

  return problems;
}
