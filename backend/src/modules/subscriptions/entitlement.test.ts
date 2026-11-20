import { describe, expect, it } from 'vitest';
import {
  accessOf,
  graceEnd,
  isPrepaid,
  quotaWindow,
  termAfterPayment,
  usageShare,
  warningLevelOf,
  type Term,
} from './entitlement';

const at = (iso: string) => new Date(iso);
/** A month paid on 13 November (Dominican time), through 13 December. */
const TERM: Term = {
  anchorAt: at('2026-11-13T04:00:00Z'),
  periodMonths: 1,
  periods: 1,
  paidThrough: at('2026-12-13T04:00:00Z'),
};

describe('who is charged in advance', () => {
  const plain = { _id: 'a', plan: 'pro' as const };

  it('is whoever BillingSoft charges directly for a published plan', () => {
    expect(isPrepaid(plain)).toBe(true);
    expect(isPrepaid({ ...plain, plan: 'essential' })).toBe(true);
  });

  it('is not BillingSoft itself, a partner, its customers or a custom plan', () => {
    expect(isPrepaid(plain, 'a')).toBe(false);
    expect(isPrepaid({ ...plain, plan: 'partner' })).toBe(false);
    expect(isPrepaid({ ...plain, partnerId: 'p' })).toBe(false);
    expect(isPrepaid({ ...plain, plan: 'custom' })).toBe(false);
  });
});

describe('what an Organization may do', () => {
  it('works through its trial, and is locked once it ends without a payment', () => {
    const trialEndsAt = at('2026-11-25T12:00:00Z');
    expect(accessOf({ trialEndsAt }, at('2026-11-20T12:00:00Z'))).toEqual({ status: 'trial' });
    expect(accessOf({ trialEndsAt }, at('2026-11-25T12:00:00Z'))).toEqual({
      status: 'locked',
      lockedReason: 'trial_ended',
    });
  });

  it('works while the term it paid for runs, then for the grace days, then is locked', () => {
    expect(accessOf({ term: TERM }, at('2026-12-12T20:00:00Z')).status).toBe('active');

    const grace = accessOf({ term: TERM }, at('2026-12-13T04:00:00Z'));
    expect(grace.status).toBe('grace');
    expect(grace.graceEndsAt).toEqual(graceEnd(TERM.paidThrough));
    expect(graceEnd(TERM.paidThrough).toISOString()).toBe('2026-12-16T04:00:00.000Z');

    expect(accessOf({ term: TERM }, at('2026-12-16T04:00:00Z'))).toEqual({
      status: 'locked',
      lockedReason: 'payment_required',
    });
  });

  it('stops the day a cancelled term ends, with no grace days: grace is for a renewal that failed', () => {
    const canceled = { ...TERM, canceledAt: at('2026-11-20T15:00:00Z') };

    expect(accessOf({ term: canceled }, at('2026-12-12T20:00:00Z')).status).toBe('active');
    expect(accessOf({ term: canceled }, at('2026-12-13T04:00:00Z'))).toEqual({
      status: 'locked',
      lockedReason: 'canceled',
    });
  });

  it('is locked with nothing paid and no trial', () => {
    expect(accessOf({}, at('2026-11-20T12:00:00Z'))).toEqual({
      status: 'locked',
      lockedReason: 'payment_required',
    });
  });

  it('a payment ends the trial’s hold on it: a lapsed term is not a trial that ended', () => {
    expect(
      accessOf({ trialEndsAt: at('2026-11-01T00:00:00Z'), term: TERM }, at('2027-02-01T00:00:00Z')),
    ).toEqual({ status: 'locked', lockedReason: 'payment_required' });
  });
});

describe('the period its transactions are counted in', () => {
  it('runs from one monthly anniversary of the day it paid to the next', () => {
    const window = quotaWindow(TERM.anchorAt, at('2026-12-20T15:00:00Z'));
    expect(window.start.toISOString()).toBe('2026-12-13T04:00:00.000Z');
    expect(window.end.toISOString()).toBe('2027-01-13T04:00:00.000Z');
  });

  it('starts a new one on the anniversary itself, at Dominican midnight', () => {
    expect(quotaWindow(TERM.anchorAt, at('2026-12-13T03:59:59Z')).start.toISOString()).toBe(
      '2026-11-13T04:00:00.000Z',
    );
    expect(quotaWindow(TERM.anchorAt, at('2026-12-13T04:00:00Z')).start.toISOString()).toBe(
      '2026-12-13T04:00:00.000Z',
    );
  });

  it('is monthly even for a year paid at once', () => {
    const window = quotaWindow(TERM.anchorAt, at('2027-03-01T12:00:00Z'));
    expect(window.start.toISOString()).toBe('2027-02-13T04:00:00.000Z');
  });

  it('follows the anniversary into shorter months', () => {
    const anchor = at('2026-01-31T04:00:00Z');
    expect(quotaWindow(anchor, at('2026-02-28T16:00:00Z')).start.toISOString()).toBe(
      '2026-02-28T04:00:00.000Z',
    );
    expect(quotaWindow(anchor, at('2026-03-31T16:00:00Z')).start.toISOString()).toBe(
      '2026-03-31T04:00:00.000Z',
    );
  });
});

describe('what a payment does to the term', () => {
  it('starts one the day it is paid', () => {
    const term = termAfterPayment(undefined, 1, at('2026-11-13T15:00:00Z'), false);
    expect(term).toEqual(TERM);
  });

  it('extends it from its anniversary when it continues it, however late it was paid', () => {
    const next = termAfterPayment(TERM, 1, at('2026-12-15T15:00:00Z'), true);
    expect(next.periods).toBe(2);
    expect(next.anchorAt).toEqual(TERM.anchorAt);
    expect(next.paidThrough.toISOString()).toBe('2027-01-13T04:00:00.000Z');
  });

  it('starts over when paying would still leave it behind', () => {
    const next = termAfterPayment(TERM, 1, at('2027-02-10T15:00:00Z'), true);
    expect(next.periods).toBe(1);
    expect(next.anchorAt.toISOString()).toBe('2027-02-10T04:00:00.000Z');
  });

  it('starts over for a payment that does not continue the term, as a plan change does', () => {
    const next = termAfterPayment(TERM, 1, at('2026-11-23T15:00:00Z'), false);
    expect(next.anchorAt.toISOString()).toBe('2026-11-23T04:00:00.000Z');
    expect(next.paidThrough.toISOString()).toBe('2026-12-23T04:00:00.000Z');
  });

  it('counts a year as twelve months, to the same day', () => {
    const next = termAfterPayment(undefined, 12, at('2026-11-13T15:00:00Z'), false);
    expect(next.paidThrough.toISOString()).toBe('2027-11-13T04:00:00.000Z');
  });
});

describe('the warnings', () => {
  it('counts what can still be issued, plan and bought transactions together', () => {
    expect(usageShare(240, 300, 0)).toBe(80);
    expect(usageShare(240, 300, 500)).toBeCloseTo(30);
    // 320 issued of 300 included, 20 of them bought, 80 bought left: 320 of 400.
    expect(usageShare(320, 300, 80)).toBe(80);
    expect(usageShare(0, 0, 0)).toBe(0);
  });

  it('names the highest level reached', () => {
    expect(warningLevelOf(79.9)).toBe(0);
    expect(warningLevelOf(80)).toBe(80);
    expect(warningLevelOf(89.9)).toBe(80);
    expect(warningLevelOf(90)).toBe(90);
    expect(warningLevelOf(100)).toBe(100);
  });
});
