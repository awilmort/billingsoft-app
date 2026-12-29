import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import { closedContractOf, type ContractState } from './contractClosing';

const STARTED = new Date('2026-10-13T04:00:00Z');
/** 20 November 2026, 11:00 in Santo Domingo. */
const AT = new Date('2026-11-20T15:00:00Z');

const ORGANIZATION = new Types.ObjectId();
const PARTNER = new Types.ObjectId();

/** An Organization an operator bills by transfer, on Esencial since 13 October. */
const transfer = (fields: Partial<ContractState> = {}): ContractState => ({
  _id: ORGANIZATION,
  plan: 'essential',
  isActive: true,
  billing: { manual: true },
  contract: { monthlyPrice: 475, startedAt: STARTED },
  ...fields,
});

describe('closedContractOf', () => {
  it('keeps the contract of an Organization that is deactivated, with the day it ended still its own', () => {
    expect(closedContractOf(transfer(), transfer({ isActive: false }), AT)).toEqual({
      plan: 'essential',
      monthlyPrice: 475,
      startedAt: STARTED,
      endedAt: AT,
      endsOn: '2026-11-21',
      payerId: ORGANIZATION,
    });
  });

  it('keeps the one a new plan replaces, which is the old plan’s until the day the new one starts', () => {
    const after = transfer({
      plan: 'pro',
      contract: { monthlyPrice: 800, startedAt: AT },
    });
    expect(closedContractOf(transfer(), after, AT)).toMatchObject({
      plan: 'essential',
      monthlyPrice: 475,
      endsOn: '2026-11-20',
    });
  });

  it('keeps a custom contract with its transactions', () => {
    const before = transfer({
      plan: 'custom',
      contract: { monthlyPrice: 12_000, transactions: 30_000, startedAt: STARTED },
    });
    expect(closedContractOf(before, { ...before, isActive: false }, AT)).toMatchObject({
      plan: 'custom',
      transactions: 30_000,
      monthlyPrice: 12_000,
    });
  });

  it('keeps a partner’s customer’s and a partner’s own', () => {
    const customer = transfer({ partnerId: PARTNER, billing: null });
    expect(closedContractOf(customer, { ...customer, isActive: false }, AT)).toMatchObject({
      payerId: PARTNER,
    });
    const partner = transfer({ plan: 'partner', billing: null });
    expect(closedContractOf(partner, { ...partner, isActive: false }, AT)).not.toBeNull();
  });

  it('keeps the one an Organization leaves when it chooses to pay by card, which has no extras', () => {
    expect(
      closedContractOf(transfer(), transfer({ billing: { manual: null } }), AT),
    ).not.toBeNull();
  });

  it('keeps nothing when nothing ends', () => {
    expect(closedContractOf(transfer(), transfer(), AT)).toBeNull();
  });

  it('keeps nothing of a card Organization: what it issued beyond its plan it bought in packs', () => {
    const card = transfer({ billing: null });
    expect(closedContractOf(card, { ...card, isActive: false }, AT)).toBeNull();
    // Nor of one that moves to pay by transfer: it had none to charge.
    expect(closedContractOf(card, transfer(), AT)).toBeNull();
  });

  it('keeps nothing of a trial, or of an Organization that was already ended', () => {
    const trial = transfer({ trialEndsAt: new Date('2026-12-01T00:00:00Z') });
    expect(closedContractOf(trial, { ...trial, isActive: false }, AT)).toBeNull();
    const ended = transfer({ isActive: false });
    expect(closedContractOf(ended, transfer(), AT)).toBeNull();
  });

  it('keeps nothing of a plan that was only quoted: it has no transactions to count', () => {
    const quoted = transfer({ plan: 'custom', contract: null });
    expect(closedContractOf(quoted, { ...quoted, isActive: false }, AT)).toBeNull();
  });
});
