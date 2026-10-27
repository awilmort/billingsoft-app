import { z } from 'zod';

/** A MongoDB ObjectId as the API sends it: 24 lowercase hex characters. */
export const objectIdSchema = z.string().regex(/^[0-9a-f]{24}$/, 'Identificador no válido.');
