import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { SystemsDevicesWorkspace } from '@/features/operations/systems-devices/components/SystemsDevicesWorkspace';

export const Route = createFileRoute('/_app/_site/operations/systems-devices')({
  validateSearch: z.object({
    q: z.string().optional().catch(undefined),
    /** The device whose file is open; other pages link here with it. */
    inspect: z.string().optional().catch(undefined),
  }),
  staticData: { title: '设备' },
  component: SystemsDevicesWorkspace,
});
