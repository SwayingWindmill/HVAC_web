import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { RealtimeWorkspace } from '@/features/operations/realtime/components/RealtimeWorkspace';

export const Route = createFileRoute('/_app/_site/operations/realtime')({
  validateSearch: z.object({
    view: z.literal('3d').optional().catch(undefined),
    window: z.enum(['6h', '24h']).optional().catch(undefined),
    inspect: z.string().optional().catch(undefined),
    // The 三维 view's camera angle, floor cut and switches (docs/specs/digital-twin.md).
    angle: z.enum(['overview', 'plant', 'terminal']).optional().catch(undefined),
    floor: z.number().int().min(1).max(9).optional().catch(undefined),
    shell: z.literal('off').optional().catch(undefined),
    pipes: z.literal('on').optional().catch(undefined),
  }),
  staticData: { title: '实时运行' },
  component: RealtimeWorkspace,
});
