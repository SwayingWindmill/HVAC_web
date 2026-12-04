import { createFileRoute, redirect } from '@tanstack/react-router';
import { z } from 'zod';
import { AlarmsWorkspace } from '@/features/alarms/components/AlarmsWorkspace';

const severity = z.enum(['CRITICAL', 'MAJOR', 'MINOR', 'WARNING', 'INFO']);

export const Route = createFileRoute('/_app/_site/operations/alarms')({
  validateSearch: z.object({
    /** Old links to the rules tab; the rules now live on 规则与策略. */
    tab: z.enum(['rules']).optional().catch(undefined),
    window: z.enum(['6h', '24h', '7d']).optional().catch(undefined),
    view: z.enum(['active', 'unack', 'suppressed', 'cleared', 'all']).optional().catch(undefined),
    severity: z.array(severity).optional().catch(undefined),
    device: z.string().optional().catch(undefined),
    q: z.string().optional().catch(undefined),
    inspect: z.string().optional().catch(undefined),
  }),
  beforeLoad: ({ search }) => {
    if (search.tab === 'rules') throw redirect({ to: '/settings/rules', search: { site: search.site }, replace: true });
  },
  staticData: { title: '告警' },
  component: AlarmsWorkspace,
});
