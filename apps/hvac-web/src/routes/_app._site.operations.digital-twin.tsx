import { createFileRoute, redirect } from '@tanstack/react-router';

// The digital twin is the realtime page's 三维 view now; old links land there.
export const Route = createFileRoute('/_app/_site/operations/digital-twin')({
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/operations/realtime', search: { site: search.site, view: '3d' }, replace: true });
  },
});
