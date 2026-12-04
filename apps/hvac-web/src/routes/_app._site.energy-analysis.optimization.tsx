import { createFileRoute, redirect } from '@tanstack/react-router';
import { z } from 'zod';

// 优化建议 became the 候选建议 tab of 节能; old links and bookmarks land there.
export const Route = createFileRoute('/_app/_site/energy-analysis/optimization')({
  validateSearch: z.object({ view: z.enum(['proposal', 'analysis']).optional().catch(undefined) }),
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/energy-analysis/conservation',
      search: { site: search.site, tab: 'candidates', view: search.view === 'analysis' ? 'analysis' : undefined },
      replace: true,
    });
  },
});
