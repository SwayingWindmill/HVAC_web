import { createFileRoute, redirect } from '@tanstack/react-router';

// 用电负荷 is a tab of 能耗分析 (DESIGN.md §1 事实归属): the old address lands on it.
export const Route = createFileRoute('/_app/_site/energy-analysis/load')({
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/energy-analysis/consumption', search: { site: search.site, metric: 'load' }, replace: true });
  },
});
