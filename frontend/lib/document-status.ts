import type { DocumentStatus } from '@billingsoft/shared';

/** How each status reads at a glance (its badge variant): settled, needing attention, or refused. */
export const DOCUMENT_STATUS_VARIANTS: Readonly<
  Record<DocumentStatus, 'neutral' | 'success' | 'warning' | 'destructive'>
> = {
  signed: 'warning',
  in_process: 'neutral',
  accepted: 'success',
  conditionally_accepted: 'warning',
  rejected: 'destructive',
  unresolved: 'warning',
  annulled: 'neutral',
};
