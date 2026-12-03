import { z } from 'zod';

export const trendsSearchSchema = z.object({
  preset: z
    .enum(['plant-overview', 'chiller-comparison', 'pump-hydraulics', 'outdoor-load'])
    .optional()
    .catch(undefined),
  points: z.string().optional().catch(undefined),
  window: z.enum(['1h', '6h', 'today', '7d', 'custom']).optional().catch(undefined),
  from: z.string().optional().catch(undefined),
  to: z.string().optional().catch(undefined),
  granularity: z
    .enum(['MINUTE', 'FIVE_MINUTE', 'QUARTER_HOUR', 'HOUR', 'DAY'])
    .optional()
    .catch(undefined),
  compare: z.enum(['prev']).optional().catch(undefined),
  /** The reading opened as a large chart. */
  focus: z.string().optional().catch(undefined),
  /** Rows ordered by device instead of problems first. */
  order: z.enum(['device']).optional().catch(undefined),
  source: z.enum(['alarm', 'diagnostic']).optional().catch(undefined),
  sourceId: z.string().optional().catch(undefined),
  sourceTitle: z.string().optional().catch(undefined),
});

export type TrendsSearch = z.infer<typeof trendsSearchSchema>;
