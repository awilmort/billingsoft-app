import { describe, expect, it } from 'vitest';
import { readEvent } from './events';

const RECEIVED = new Date('2026-11-17T12:00:00Z');
const event = (type: string, object: unknown, wrapped = true) => ({
  id: 'evt_1',
  type,
  created: 1_790_000_000,
  data: wrapped ? { object } : object,
});

describe('readEvent', () => {
  it('reads a paid invoice: its payment, subscription and amount', () => {
    const fact = readEvent(
      event('invoice.paid', {
        id: 'in_1',
        subscription: 'sub_1',
        customer: 'cus_1',
        amount_paid: 94_400,
        currency: 'dop',
        payment_intent: 'pi_1',
        subscription_details: { metadata: { organizationId: 'org_1' } },
      }),
      RECEIVED,
    );

    expect(fact).toMatchObject({
      kind: 'payment_received',
      paymentRef: 'pi_1',
      invoiceRef: 'in_1',
      subscriptionId: 'sub_1',
      organizationId: 'org_1',
      amountCents: 94_400,
    });
  });

  it('reads the object from `data` itself when it is not nested, and falls back to the invoice id', () => {
    const fact = readEvent(
      event(
        'invoice.paid',
        { id: 'in_2', amount_paid: 5_000, subscription: { id: 'sub_2' } },
        false,
      ),
      RECEIVED,
    );

    expect(fact).toMatchObject({ paymentRef: 'in_2', subscriptionId: 'sub_2', amountCents: 5_000 });
  });

  it('never guesses: an invoice without an amount is unreadable', () => {
    expect(
      readEvent(event('invoice.paid', { id: 'in_3', amount_paid: 0 }), RECEIVED),
    ).toMatchObject({
      kind: 'unreadable',
    });
    expect(readEvent(event('invoice.paid', {}), RECEIVED)).toMatchObject({ kind: 'unreadable' });
  });

  it('reads a paid pay-link session with the charge it travelled with', () => {
    const fact = readEvent(
      event('checkout.session.completed', {
        id: 'cs_1',
        mode: 'payment',
        payment_status: 'paid',
        amount_total: 94_400,
        payment_intent: 'pi_9',
        metadata: { chargeId: 'abc', organizationId: 'org_1' },
      }),
      RECEIVED,
    );

    expect(fact).toMatchObject({
      kind: 'checkout_completed',
      mode: 'payment',
      paid: true,
      payment: { paymentRef: 'pi_9', chargeId: 'abc', amountCents: 94_400 },
    });
  });

  it('reads the fee a pay link added to the balance, when it carried one', () => {
    const payment = (metadata: Record<string, string>) =>
      readEvent(
        event('checkout.session.completed', {
          id: 'cs_1',
          mode: 'payment',
          payment_status: 'paid',
          amount_total: 99_000,
          payment_intent: 'pi_9',
          metadata: { chargeId: 'abc', ...metadata },
        }),
        RECEIVED,
      );

    expect(payment({ cardFeeNetCents: '4000', cardFeeGrossCents: '4720' })).toMatchObject({
      payment: { cardFee: { netCents: 4000, grossCents: 4720 } },
    });
    expect(payment({})).not.toHaveProperty('payment.cardFee');
    expect(payment({ cardFeeNetCents: 'x', cardFeeGrossCents: '4720' })).not.toHaveProperty(
      'payment.cardFee',
    );
  });

  it('reads a subscription checkout without treating it as a payment', () => {
    const fact = readEvent(
      event('checkout.session.completed', {
        id: 'cs_2',
        mode: 'subscription',
        subscription: 'sub_1',
        customer: 'cus_1',
        payment_status: 'no_payment_required',
      }),
      RECEIVED,
    );

    expect(fact).toMatchObject({ mode: 'subscription', subscriptionId: 'sub_1' });
    expect(fact).not.toHaveProperty('payment');
  });

  it('reads a subscription charged at checkout as a payment named by its invoice', () => {
    const fact = readEvent(
      event('checkout.session.completed', {
        id: 'cs_3',
        mode: 'subscription',
        subscription: 'sub_1',
        customer: 'cus_1',
        payment_status: 'paid',
        amount_total: 105_119,
        currency: 'dop',
        invoice: 'in_1',
        payment_intent: null,
      }),
      RECEIVED,
    );

    expect(fact).toMatchObject({
      kind: 'checkout_completed',
      mode: 'subscription',
      invoice: { ref: 'in_1', amountCents: 105_119, currency: 'dop' },
    });
  });

  it('reads the period an active subscription’s update names, with its invoice and its price', () => {
    const fact = readEvent(
      event('customer.subscription.updated', {
        id: 'sub_1',
        status: 'active',
        currency: 'dop',
        latest_invoice: 'in_9',
        items: {
          data: [
            { quantity: 1, current_period_start: 1_795_000_000, price: { unit_amount: 5_000 } },
          ],
        },
      }),
      RECEIVED,
    );
    expect(fact).toMatchObject({
      kind: 'subscription_changed',
      status: 'active',
      period: {
        invoiceRef: 'in_9',
        amountCents: 5_000,
        startsAt: new Date(1_795_000_000_000),
      },
    });
    expect(
      readEvent(
        event('customer.subscription.updated', {
          id: 'sub_1',
          status: 'past_due',
          latest_invoice: 'in_9',
          items: { data: [{ current_period_start: 1, price: { unit_amount: 5_000 } }] },
        }),
        RECEIVED,
      ),
    ).not.toHaveProperty('period');
  });

  it('reads a deleted subscription as canceled whatever its last status was', () => {
    expect(
      readEvent(
        event('customer.subscription.deleted', { id: 'sub_1', status: 'active' }),
        RECEIVED,
      ),
    ).toMatchObject({ kind: 'subscription_changed', status: 'canceled' });
  });

  it('ignores events BillingSoft does not act on', () => {
    expect(readEvent(event('payment_intent.succeeded', { id: 'pi_1' }), RECEIVED)).toEqual({
      kind: 'ignored',
    });
  });
});
