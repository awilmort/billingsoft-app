import { z } from 'zod';

/**
 * DGII environments (BILLINGSOFT_ARCHITECTURE.md §3.5): the `{ambiente}` URL segment of every DGII
 * endpoint. Which one the backend talks to is a single setting, independent of where it is hosted.
 */
export const DGII_ENVIRONMENTS = ['testecf', 'certecf', 'ecf'] as const;

export const dgiiEnvironmentSchema = z.enum(DGII_ENVIRONMENTS);

export type DgiiEnvironment = z.infer<typeof dgiiEnvironmentSchema>;

/** e-CF document types (BILLINGSOFT_ARCHITECTURE.md §3.1), as the two digits that appear in an e-NCF. */
export const ECF_TYPES = ['31', '32', '33', '34', '41', '43', '44', '45', '46', '47'] as const;

export const ecfTypeSchema = z.enum(ECF_TYPES);

export type EcfType = z.infer<typeof ecfTypeSchema>;
