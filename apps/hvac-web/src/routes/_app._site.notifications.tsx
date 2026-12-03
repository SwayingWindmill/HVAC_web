import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { NotificationCenter } from '@/features/notifications/NotificationCenter';

export const Route = createFileRoute('/_app/_site/notifications')({
  validateSearch: z.object({
    view: z.enum(['unread', 'mine', 'all']).optional().catch(undefined),
    source: z.enum(['alarm', 'work', 'command']).optional().catch(undefined),
  }),
  staticData: { title: '通知' },
  component: NotificationCenter,
});
