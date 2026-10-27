import { z } from 'zod';
import { dgiiEnvironmentSchema } from './dgii';

/** `GET /api/health`: 200 when every dependency answers, 503 (same shape) when one does not. */
export const healthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  mongo: z.enum(['up', 'down']),
  dgiiEnvironment: dgiiEnvironmentSchema,
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
