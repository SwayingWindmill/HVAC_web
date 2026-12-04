import { createFileRoute, redirect } from '@tanstack/react-router';
import { z } from 'zod';
import { DiagnosticsWorkspace } from '@/features/diagnostics/components/DiagnosticsWorkspace';

export const Route = createFileRoute('/_app/_site/operations/diagnostics')({
  validateSearch: z.object({
    range: z.enum(['7d', 'all']).optional().catch(undefined),
    inspect: z.string().optional().catch(undefined),
    /** Old links to the waveform view; waveform rules now live on 规则与策略. */
    view: z.enum(['waveforms']).optional().catch(undefined),
  }),
  beforeLoad: ({ search }) => {
    if (search.view === 'waveforms') throw redirect({ to: '/settings/rules', search: { site: search.site, section: 'waveforms' }, replace: true });
  },
  staticData: { title: '故障诊断' },
  component: DiagnosticsWorkspace,
});
