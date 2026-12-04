import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { RULES_SECTIONS } from '@/features/rules/rules-sections';
import { RulesWorkspace } from '@/features/rules/components/RulesWorkspace';

export const Route = createFileRoute('/_app/_site/settings/rules')({
  validateSearch: z.object({
    section: z.enum(RULES_SECTIONS).optional().catch(undefined),
  }),
  staticData: { title: '规则与策略' },
  component: RulesWorkspace,
});
