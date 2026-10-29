import type { DgiiEnvironment } from '@billingsoft/shared';
import type { CertificateCustody } from '../certificates/certificateCustody';
import { createDgiiClient, type DgiiClient } from './dgiiClient';
import { createDgiiSessions } from './sessions';

export interface DgiiClientsDependencies {
  custody: Pick<CertificateCustody, 'sign'>;
  now: () => Date;
  /** Injected in tests; the global `fetch` otherwise. */
  fetch?: typeof fetch;
}

/**
 * DGII's services of each environment (BILLINGSOFT_ARCHITECTURE.md §3.5): an Organization is
 * certified against one (`Organization.ambiente`), and its documents go where it is. One client, with
 * its own session cache, per environment, made when first needed.
 */
export function createDgiiClients({ custody, now, fetch }: DgiiClientsDependencies) {
  const clients = new Map<DgiiEnvironment, DgiiClient>();
  return (environment: DgiiEnvironment): DgiiClient => {
    let client = clients.get(environment);
    if (!client) {
      const sessions = createDgiiSessions({ environment, custody, now, fetch });
      client = createDgiiClient({ environment, sessions, fetch });
      clients.set(environment, client);
    }
    return client;
  };
}

export type DgiiClients = ReturnType<typeof createDgiiClients>;
