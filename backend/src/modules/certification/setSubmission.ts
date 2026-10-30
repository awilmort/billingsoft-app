import type { SetDocumentStatus } from '@billingsoft/shared';
import type { DgiiClient, DgiiMessage, DgiiStatus } from '../dgii/dgiiClient';

/**
 * Sending DGII's test sets to its `certecf` services (the certification wizard), one step at a time:
 * a browser cannot wait the minutes DGII takes over a whole set, so each call does one thing (poll
 * the document DGII is validating, or send the next) and the wizard calls again.
 *
 * The order is DGII's own ("Orden de Emisión de Comprobantes para las Pruebas"): the e-CFs first,
 * then the notes (33, 34), which modify documents DGII must have accepted, then the summaries (RFCE)
 * of the small consumer invoices. A document is sent only when everything before it is accepted. A
 * rejection stops the set: DGII's rules make the applicant start again with a new one.
 */

/** What the engine needs to know of a stored set document. */
export interface SetItem {
  key: string;
  kind: 'ecf' | 'rfce' | 'consumer' | 'acecf';
  type: string;
  fileName: string;
  xml: string;
  status: SetDocumentStatus;
  trackId?: string | null;
  messages: string[];
}

export type SetClient = Pick<DgiiClient, 'submitEcf' | 'submitRfce' | 'submitApproval' | 'result'>;

/** What the next call does: poll or send `item`, or nothing, the set being done or stopped. */
export type SetAction =
  { do: 'poll' | 'submit'; item: SetItem } | { do: 'idle'; phase: 'complete' | 'blocked' };

/** What a step changed about its document. */
export type SetUpdate = Pick<SetItem, 'status' | 'messages'> & { trackId?: string };

const NOTE_TYPES = ['33', '34'];

/** Whether DGII is done with it, happily. */
const isAccepted = ({ status }: SetItem) =>
  status === 'accepted' || status === 'conditionally_accepted';

/** The documents sent to DGII's services, in the order they are sent, by group. */
function sendingGroups(items: SetItem[]): SetItem[][] {
  const sent = items.filter(({ kind }) => kind !== 'consumer');
  return [
    sent.filter(({ kind, type }) => kind !== 'rfce' && !NOTE_TYPES.includes(type)),
    sent.filter(({ kind, type }) => kind !== 'rfce' && NOTE_TYPES.includes(type)),
    sent.filter(({ kind }) => kind === 'rfce'),
  ];
}

export function nextAction(items: SetItem[]): SetAction {
  const groups = sendingGroups(items);
  if (groups.flat().some(({ status }) => status === 'rejected')) {
    return { do: 'idle', phase: 'blocked' };
  }
  for (const group of groups) {
    const waiting = group.find(({ status }) => status === 'in_process');
    if (waiting) return { do: 'poll', item: waiting };
    const next = group.find(({ status }) => status === 'ready');
    if (next) return { do: 'submit', item: next };
  }
  return { do: 'idle', phase: 'complete' };
}

/** Where the set stands as a whole. */
export function phaseOf(items: SetItem[]): 'ready' | 'sending' | 'blocked' | 'complete' {
  const sent = items.filter(({ kind }) => kind !== 'consumer');
  if (sent.some(({ status }) => status === 'rejected')) return 'blocked';
  if (sent.every(isAccepted)) return 'complete';
  return sent.every(({ status }) => status === 'ready') ? 'ready' : 'sending';
}

/** DGII's messages as the wizard shows them: each code with its message. */
export const messagesOf = (messages: DgiiMessage[]) =>
  messages.map(({ code, message }) => [code, message].filter(Boolean).join(' '));

/** DGII has not found it (yet) is the same as still validating it. */
const statusOf = (status: DgiiStatus): SetDocumentStatus =>
  status === 'not_found' ? 'in_process' : status;

/** Does what `action` says, and reports what changed. DGII refusing the call itself throws. */
export async function perform(
  client: SetClient,
  { do: verb, item }: Extract<SetAction, { item: SetItem }>,
): Promise<SetUpdate> {
  if (verb === 'poll') {
    const result = await client.result(item.trackId!);
    return { status: statusOf(result.status), messages: messagesOf(result.messages) };
  }
  if (item.kind === 'acecf') {
    const result = await client.submitApproval(item.fileName, item.xml);
    return {
      status: result.accepted ? 'accepted' : 'rejected',
      messages: result.messages,
    };
  }
  if (item.kind === 'rfce') {
    const result = await client.submitRfce(item.fileName, item.xml);
    return { status: statusOf(result.status), messages: messagesOf(result.messages) };
  }
  const trackId = await client.submitEcf(item.fileName, item.xml);
  return { status: 'in_process', messages: [], trackId };
}
