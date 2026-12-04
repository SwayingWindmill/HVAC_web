import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { STAGES } from '@/features/conservation/conservation-model';
import { ConservationWorkspace } from '@/features/conservation/components/ConservationWorkspace';

export const conservationSearchSchema = z.object({
  tab: z.enum(STAGES).optional().catch(undefined),
  /** 候选建议 only: the solver comparison and load forecast behind the candidates. */
  view: z.enum(['analysis']).optional().catch(undefined),
  /** The candidate shown in the right column. */
  candidate: z.string().optional().catch(undefined),
  /** The measure shown in the right column. */
  measure: z.string().optional().catch(undefined),
  /** The measure opened in the side sheet. */
  inspect: z.string().optional().catch(undefined),
});

export const Route = createFileRoute('/_app/_site/energy-analysis/conservation')({
  validateSearch: conservationSearchSchema,
  staticData: { title: '节能' },
  component: ConservationWorkspace,
});
