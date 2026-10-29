import { describe, expect, it } from 'vitest';
import {
  nextAction,
  perform,
  phaseOf,
  type SetAction,
  type SetClient,
  type SetItem,
} from './setSubmission';

const item = (key: string, overrides: Partial<SetItem> = {}): SetItem => ({
  key,
  kind: 'ecf',
  type: key.slice(1, 3),
  fileName: `131918794${key}.xml`,
  xml: `<ECF>${key}</ECF>`,
  status: 'ready',
  messages: [],
  ...overrides,
});

const INVOICE = item('E310000000001');
const CREDIT_NOTE = item('E340000000002');
const DEBIT_NOTE = item('E330000000001');
const SUMMARY = item('E320000000011', { kind: 'rfce' });
const FULL_CONSUMER = item('E320000000011', { kind: 'consumer' });
const accepted = (it: SetItem): SetItem => ({ ...it, status: 'accepted' });

describe('nextAction', () => {
  it('sends the e-CFs first, then the notes, then the summaries (DGII’s order)', () => {
    const items = [SUMMARY, CREDIT_NOTE, DEBIT_NOTE, FULL_CONSUMER, INVOICE];

    expect(nextAction(items)).toEqual({ do: 'submit', item: INVOICE });
    expect(nextAction([accepted(INVOICE), SUMMARY, CREDIT_NOTE, DEBIT_NOTE])).toEqual({
      do: 'submit',
      item: CREDIT_NOTE,
    });
    expect(
      nextAction([accepted(INVOICE), accepted(CREDIT_NOTE), accepted(DEBIT_NOTE), SUMMARY]),
    ).toEqual({ do: 'submit', item: SUMMARY });
  });

  it('polls the document DGII is validating before sending anything else', () => {
    const validating = { ...INVOICE, status: 'in_process' as const, trackId: 'track-1' };

    expect(nextAction([validating, item('E410000000001')])).toEqual({
      do: 'poll',
      item: validating,
    });
  });

  it('does not move to the next group while the last of one is still being validated', () => {
    const validating = { ...INVOICE, status: 'in_process' as const, trackId: 'track-1' };

    expect(nextAction([validating, CREDIT_NOTE])).toEqual({ do: 'poll', item: validating });
  });

  it('never sends the full consumer invoices: DGII’s portal takes those', () => {
    expect(nextAction([accepted(SUMMARY), FULL_CONSUMER])).toEqual({
      do: 'idle',
      phase: 'complete',
    });
  });

  it('stops at a rejection', () => {
    const rejected = { ...INVOICE, status: 'rejected' as const };

    expect(nextAction([rejected, CREDIT_NOTE])).toEqual({ do: 'idle', phase: 'blocked' });
  });

  it('is done when everything sent is accepted, a conditional acceptance included', () => {
    const conditional = { ...INVOICE, status: 'conditionally_accepted' as const };

    expect(nextAction([conditional, accepted(SUMMARY)])).toEqual({
      do: 'idle',
      phase: 'complete',
    });
  });
});

describe('phaseOf', () => {
  it.each([
    ['nothing sent', [INVOICE, SUMMARY], 'ready'],
    ['some sent', [accepted(INVOICE), SUMMARY], 'sending'],
    ['all accepted', [accepted(INVOICE), accepted(SUMMARY)], 'complete'],
    ['one rejected', [{ ...INVOICE, status: 'rejected' as const }, SUMMARY], 'blocked'],
  ] as const)('is %s', (_case, items, phase) => {
    expect(phaseOf([...items, FULL_CONSUMER])).toBe(phase);
  });
});

/** A DGII that answers every call with what the test says, recording what it was asked. */
function fakeDgii(): SetClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    submitEcf: (_name, xml) => {
      calls.push(`ecf ${xml}`);
      return Promise.resolve('track-1');
    },
    submitRfce: (_name, xml) => {
      calls.push(`rfce ${xml}`);
      return Promise.resolve({
        status: 'rejected' as const,
        messages: [{ code: '102', message: 'RNC comprador no existe' }],
        encf: undefined,
        sequenceUsed: undefined,
      });
    },
    submitApproval: (_name, xml) => {
      calls.push(`acecf ${xml}`);
      return Promise.resolve({ accepted: true, messages: [] });
    },
    result: (trackId) => {
      calls.push(`result ${trackId}`);
      return Promise.resolve({
        status: 'not_found' as const,
        messages: [{ code: undefined, message: 'still validating' }],
        encf: undefined,
        sequenceUsed: undefined,
        receivedAt: undefined,
      });
    },
  };
}

describe('perform', () => {
  const submit = (it: SetItem): Extract<SetAction, { item: SetItem }> => ({
    do: 'submit',
    item: it,
  });

  it('sends an e-CF, and keeps the TrackId DGII gives to ask for its verdict', async () => {
    const dgii = fakeDgii();

    expect(await perform(dgii, submit(INVOICE))).toEqual({
      status: 'in_process',
      messages: [],
      trackId: 'track-1',
    });
    expect(dgii.calls).toEqual(['ecf <ECF>E310000000001</ECF>']);
  });

  it('takes a summary’s answer as its verdict, with DGII’s reasons', async () => {
    expect(await perform(fakeDgii(), submit(SUMMARY))).toEqual({
      status: 'rejected',
      messages: ['102 RNC comprador no existe'],
    });
  });

  it('takes an approval DGII validated as accepted', async () => {
    const dgii = fakeDgii();

    expect(await perform(dgii, submit(item('E310000000001', { kind: 'acecf' })))).toEqual({
      status: 'accepted',
      messages: [],
    });
    expect(dgii.calls[0]).toMatch(/^acecf /);
  });

  it('asks for the verdict by TrackId, and takes "not found yet" as still validating', async () => {
    const dgii = fakeDgii();
    const validating = { ...INVOICE, status: 'in_process' as const, trackId: 'track-9' };

    expect(await perform(dgii, { do: 'poll', item: validating })).toEqual({
      status: 'in_process',
      messages: ['still validating'],
    });
    expect(dgii.calls).toEqual(['result track-9']);
  });
});
