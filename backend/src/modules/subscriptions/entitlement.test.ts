import { describe, expect, it } from 'vitest';
import {
  accessOf,
  graceEnd,
  isPrepaid,
  coversPeriod,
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

  it('is never locked for payment when its plan costs nothing: it owes nothing, so it has no term to run out', () => {
    const now = at('2027-06-01T12:00:00Z');

    expect(accessOf({}, now, true)).toEqual({ status: 'active' });
    expect(accessOf({ term: TERM }, now, true)).toEqual({ status: 'active' });
    expect(
      accessOf({ term: { ...TERM, canceledAt: at('2026-11-20T15:00:00Z') } }, now, true),
    ).toEqual({
      status: 'active',
    });
    // Not free is the rule above.
    expect(accessOf({ term: TERM }, now, false).status).toBe('locked');
  });

  it('gets a few days to pay when an operator’s change made its free plan cost something, then is locked', () => {
    const paymentGraceUntil = at('2026-11-16T04:00:00Z');

    expect(accessOf({ paymentGraceUntil }, at('2026-11-15T20:00:00Z'))).toEqual({
      status: 'grace',
      graceEndsAt: paymentGraceUntil,
    });
    expect(accessOf({ paymentGraceUntil }, at('2026-11-16T04:00:00Z'))).toEqual({
      status: 'locked',
      lockedReason: 'payment_required',
    });
    // A term it paid for, or its trial, are what they were.
    expect(accessOf({ paymentGraceUntil, term: TERM }, at('2026-11-20T12:00:00Z')).status).toBe(
      'active',
    );
  });

  it('a payment ends the trial’s hold on it: a lapsed term is not a trial that ended', () => {
    expect(
      accessOf({ trialEndsAt: at('2026-11-01T00:00:00Z'), term: TERM }, at('2027-02-01T00:00:00Z')),
    ).toEqual({ status: 'locked', lockedReason: 'payment_required' });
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

describe('whether a term includes a period HandyPay began', () => {
  const starting = (anchor: string, periods: number, periodMonths = 1) => ({
    anchorAt: at(`${anchor}T04:00:00Z`),
    periodMonths,
    periods,
  });

  it('includes the one it was paid for, and not the next', () => {
    expect(coversPeriod(starting('2026-11-13', 1), at('2026-11-13T15:00:00Z'))).toBe(true);
    expect(coversPeriod(starting('2026-11-13', 1), at('2026-12-13T15:00:00Z'))).toBe(false);
    expect(coversPeriod(starting('2026-11-13', 2), at('2026-12-13T15:00:00Z'))).toBe(true);
    expect(coversPeriod(starting('2026-11-13', 1, 12), at('2027-11-13T15:00:00Z'))).toBe(false);
    expect(coversPeriod(undefined, at('2026-11-13T15:00:00Z'))).toBe(false);
  });

  // HandyPay counts months in UTC: a card entered at night began the next day there.
  it('tells periods apart at the end of a month, where the two calendars disagree', () => {
    expect(coversPeriod(starting('2027-02-28', 2), at('2027-04-01T02:00:00Z'))).toBe(true);
    expect(coversPeriod(starting('2027-02-28', 1), at('2027-04-01T02:00:00Z'))).toBe(false);
    expect(coversPeriod(starting('2027-01-30', 2), at('2027-02-28T02:00:00Z'))).toBe(true);
    expect(coversPeriod(starting('2027-01-30', 1), at('2027-02-28T02:00:00Z'))).toBe(false);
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
