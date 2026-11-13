import type { Env } from '../../config/env';

/** Whether the monthly billing job starts by itself on this server (see `Env.BILLING_AUTORUN`). */
export const billingAutorun = (env: Pick<Env, 'NODE_ENV' | 'BILLING_AUTORUN'>): boolean =>
  env.BILLING_AUTORUN === 'true' ||
  (env.NODE_ENV === 'production' && env.BILLING_AUTORUN !== 'false');
