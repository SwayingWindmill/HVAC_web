import { createFileRoute } from '@tanstack/react-router';
import { LoadWorkspace } from '@/features/load/components/LoadWorkspace';

export const Route = createFileRoute('/_app/_site/energy-analysis/load')({
  staticData: { title: '用电负荷' },
  component: LoadWorkspace,
});
