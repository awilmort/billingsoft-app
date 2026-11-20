import { currentEnvironment } from '../organizations/environment';

/**
 * What an Organization sees of its documents depends on where it is in DGII's process. While it is
 * being certified (`testecf`, `certecf`) it sees everything it issued: those documents are what the
 * process is made of. Once it is in production (`ecf`) it sees a new environment: only its real
 * documents. The earlier ones are not deleted (the certification keeps its records), only out of the
 * lists, exports and the dashboard, so no test comprobante is taken for a real one.
 */
export async function visibleDocuments(): Promise<{ environment?: 'ecf' }> {
  return (await currentEnvironment()) === 'ecf' ? { environment: 'ecf' } : {};
}

/**
 * The same fresh start for the documents other issuers sent it: in production only those received
 * in production (`ReceivedDocument.environment`) are in its inbox and counts. While it is being
 * certified it sees all of them.
 */
export const visibleReceived = visibleDocuments;
