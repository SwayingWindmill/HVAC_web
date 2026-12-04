import { createFileRoute, redirect } from '@tanstack/react-router';
import { z } from 'zod';

// 节能项目 became the 已核实 tab of 节能; a link to one measure still opens it.
export const Route = createFileRoute('/_app/_site/energy-analysis/savings')({
  validateSearch: z.object({ inspect: z.string().optional().catch(undefined) }),
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/energy-analysis/conservation',
      search: { site: search.site, tab: 'verified', inspect: search.inspect, measure: search.inspect },
      replace: true,
    });
  },
});
