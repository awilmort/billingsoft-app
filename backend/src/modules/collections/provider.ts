/**
 * What BillingSoft needs of a card processor (docs/HANDYPAY_INTEGRATION_PLAN.md §3). The core of
 * collections only ever talks to this interface: `handypay.client.ts` implements it, tests stand in
 * a fake, and a different processor would be another implementation.
 */

export interface CheckoutSession {
  id: string;
  /** Where to send the customer to enter a card. */
  url: string;
}

/** A recurring price computed when the checkout is created (HandyPay's "inline pricing"). */
export interface SubscriptionCheckoutInput {
  amountCents: number;
  currency: string;
  /** `day` exists to rehearse a renewal in the sandbox, which has no time travel. */
  interval: 'day' | 'month' | 'year';
  name: string;
  customerEmail?: string;
  /** Days before the first charge; the card is entered now. */
  trialPeriodDays?: number;
  /** One-off lines on the first invoice. */
  setupItems?: { name: string; amountCents: number; quantity: number }[];
  metadata: Record<string, string>;
  successUrl: string;
  cancelUrl: string;
}

/** A single payment of an exact amount (a pay link for one charge). */
export interface PaymentCheckoutInput {
  amountCents: number;
  currency: string;
  name: string;
  customerEmail?: string;
  metadata: Record<string, string>;
  successUrl: string;
  cancelUrl: string;
}

export interface ProviderSubscription {
  id: string;
  /** As HandyPay words it (`active`, `trialing`, `past_due`, `canceled`…). */
  status: string;
  customerId?: string;
  currentPeriodStart?: Date;
  currentPeriodEnd?: Date;
  cancelAtPeriodEnd: boolean;
  amountCents?: number;
  interval?: string;
  metadata: Record<string, string>;
}

export interface ProviderAccount {
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
}

export interface ProviderWebhookEndpoint {
  id: string;
  url: string;
  isActive: boolean;
  consecutiveFailures: number;
  mode?: string;
}

export interface ProviderRefund {
  /** The payment to refund: a checkout session (`cs_…`) or a payment intent (`pi_…`). */
  paymentRef: string;
  /** Pesos in centavos; omitted refunds all of it. */
  amountCents?: number;
  reason?: 'duplicate' | 'fraudulent' | 'requested_by_customer';
}

export interface CollectionProvider {
  createSubscriptionCheckout(input: SubscriptionCheckoutInput): Promise<CheckoutSession>;
  createPaymentCheckout(input: PaymentCheckoutInput): Promise<CheckoutSession>;
  getSubscription(id: string): Promise<ProviderSubscription>;
  /** Cancels at the end of the period already paid for. */
  cancelSubscription(id: string): Promise<void>;
  /** A signed page where the customer updates the card, sees invoices or cancels. */
  createPortalSession(subscriptionId: string, returnUrl?: string): Promise<{ url: string }>;
  refund(input: ProviderRefund): Promise<void>;
  getAccount(): Promise<ProviderAccount>;
  listWebhookEndpoints(): Promise<ProviderWebhookEndpoint[]>;
}

/** The processor refused or could not complete a call. Never carries a key or a card. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** HandyPay's own code (`subscription_not_found`…), when it gave one. */
    readonly code?: string,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ProviderError';
  }

  /** A retry could succeed: rate limited, or the processor failed. */
  get transient(): boolean {
    return this.status === 429 || this.status >= 500 || this.status === 0;
  }
}
