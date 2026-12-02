import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { WorkCenterWorkspace } from '@/features/work-orders/components/WorkCenterWorkspace';

export const Route = createFileRoute('/_app/_site/operations/work-center')({
  validateSearch: z.object({
    view: z.enum(['open', 'mine', 'overdue', 'unassigned', 'blocked', 'done', 'all']).optional().catch(undefined),
    inspect: z.string().optional().catch(undefined),
    page: z.coerce.number().int().positive().optional().catch(undefined),
  }),
  staticData: { title: '工单' },
  component: WorkCenterWorkspace,
});
