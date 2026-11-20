import {
  ProviderError,
  type CheckoutSession,
  type CollectionProvider,
  type PaymentCheckoutInput,
  type ProviderRefund,
  type ProviderSubscription,
  type SubscriptionCheckoutInput,
} from '../src/modules/collections/provider';

/**
 * HandyPay as a test stands it in: calls are recorded, and what it answers can be set. Sessions get
 * ids in order (`cs_1`…) and a url under `https://pay.test`.
 */
export class FakeHandyPay implements CollectionProvider {
  subscriptionCheckouts: SubscriptionCheckoutInput[] = [];
  paymentCheckouts: PaymentCheckoutInput[] = [];
  canceled: string[] = [];
  refunds: ProviderRefund[] = [];
  portals: string[] = [];
  /** Subscriptions by id: what `getSubscription` answers. */
  subscriptions = new Map<string, ProviderSubscription>();
  unreachable = false;
  account = { chargesEnabled: true, payoutsEnabled: true };
  endpoints = [
    {
      id: 'we_1',
      url: 'https://api.test/integrations/handypay/webhook',
      isActive: true,
      consecutiveFailures: 0,
    },
  ];
  private sessions = 0;

  private session(): CheckoutSession {
    const id = `cs_${++this.sessions}`;
    return { id, url: `https://pay.test/${id}` };
  }

  private guard() {
    if (this.unreachable)
      throw new ProviderError('HandyPay could not be reached', 0, 'unreachable');
  }

  createSubscriptionCheckout(input: SubscriptionCheckoutInput) {
    this.guard();
    this.subscriptionCheckouts.push(input);
    return Promise.resolve(this.session());
  }

  createPaymentCheckout(input: PaymentCheckoutInput) {
    this.guard();
    this.paymentCheckouts.push(input);
    return Promise.resolve(this.session());
  }

  getSubscription(id: string) {
    this.guard();
    const found = this.subscriptions.get(id);
    return found
      ? Promise.resolve(found)
      : Promise.reject(new ProviderError('not found', 404, 'subscription_not_found'));
  }

  cancelSubscription(id: string) {
    this.guard();
    this.canceled.push(id);
    return Promise.resolve();
  }

  createPortalSession(subscriptionId: string) {
    this.guard();
    this.portals.push(subscriptionId);
    return Promise.resolve({ url: `https://pay.test/portal/${subscriptionId}` });
  }

  refund(input: ProviderRefund) {
    this.guard();
    this.refunds.push(input);
    return Promise.resolve();
  }

  getAccount() {
    this.guard();
    return Promise.resolve(this.account);
  }

  listWebhookEndpoints() {
    this.guard();
    return Promise.resolve(this.endpoints);
  }
}
