import type {
  BillingOrganization,
  BillingOverview,
  BillingPlan,
  BillingSettingsResponse,
  Charge,
  Payment,
} from '@billingsoft/shared';

/** The API's paths, as the stub matches them. */
export const BILLING_API = '/api/platform/billing';

export const READY_ISSUER = {
  state: 'ready',
  rnc: '131000099',
  organization: { id: 'issuer', razonSocial: 'BillingSoft SRL' },
} as const;

export const OVERVIEW: BillingOverview = {
  period: '2026-11',
  outstanding: { balance: 1888, count: 2 },
  overdue: { balance: 944, count: 1 },
  collectedThisMonth: { amount: 500, count: 3 },
  ecf: { notIssued: 0, needAttention: 0 },
  requests: 0,
  issuer: READY_ISSUER,
};

export const CHARGE: Charge = {
  id: 'c1',
  number: 'COB-000001',
  kind: 'monthly',
  organization: { id: 'o1', razonSocial: 'Hotel Ejemplo SRL', rnc: '131000301' },
  period: '2026-10',
  lines: [
    {
      kind: 'plan',
      description: 'Suscripción BillingSoft — plan Pro (octubre 2026)',
      quantity: 1,
      amount: 800,
    },
  ],
  subtotal: 800,
  tax: 'itbis18',
  itbis: 144,
  total: 944,
  paidAmount: 0,
  balance: 944,
  status: 'open',
  overdue: false,
  dueDate: '2026-11-23',
  createdAt: '2026-11-01T12:00:00.000Z',
  createdBy: 'system:billing',
};

export const PAYMENT: Payment = {
  id: 'p1',
  charge: { id: 'c1', number: 'COB-000001' },
  organization: { id: 'o1', razonSocial: 'Hotel Ejemplo SRL' },
  amount: 944,
  paidAt: '2026-11-05T16:00:00.000Z',
  method: 'transfer',
  reference: 'TRF-1',
  source: 'manual',
  status: 'recorded',
  recordedBy: 'ops@billingsoft.net',
  ecf: { documentId: 'd1', encf: 'E310000000001', status: 'accepted' },
  createdAt: '2026-11-05T16:00:00.000Z',
};

export const BILLING_ORGANIZATION: BillingOrganization = {
  id: 'o1',
  razonSocial: 'Hotel Ejemplo SRL',
  rnc: '131000301',
  plan: 'pro',
  billingInterval: 'monthly',
  contractedPrice: 800,
  discount: { kind: 'percent', value: 10 },
  billingEmail: 'cobros@hotel.example',
  contactEmail: 'cobros@hotel.example',
  paused: false,
  manual: true,
  packs: 0,
  isActive: true,
  balance: 944,
};

export const PLANS: BillingPlan[] = [
  { plan: 'essential', monthlyPrice: 475, users: 1, transactions: 300, history: [] },
  {
    plan: 'pro',
    monthlyPrice: 950,
    users: 3,
    transactions: 1000,
    history: [
      { previous: null, price: 800, changedAt: '2026-10-01T12:00:00.000Z', changedBy: 'system' },
      {
        previous: 800,
        price: 950,
        changedAt: '2026-11-02T12:00:00.000Z',
        changedBy: 'ops@billingsoft.net',
      },
    ],
  },
  { plan: 'max', monthlyPrice: 1500, users: 5, transactions: 3000, history: [] },
  { plan: 'business', monthlyPrice: 4500, users: 10, transactions: 10_000, history: [] },
  { plan: 'scale', monthlyPrice: 10_000, users: 20, transactions: 25_000, history: [] },
  { plan: 'partner', monthlyPrice: 1500, users: 5, transactions: 3000, history: [] },
];

export const SETTINGS: BillingSettingsResponse = {
  settings: {
    tax: 'itbis18',
    dueDays: 10,
    notifyEmail: 'contabilidad@billingsoft.net',
    paymentInstructions: 'Banco Popular, cuenta 123',
    receiptPhone: '809-555-0100',
    cardFeePercent: 4.9,
    cardFeeFixed: 24,
  },
  issuer: READY_ISSUER,
};

/** A page of `items`, as the API answers one. */
export const pageOf = <T>(items: T[], total = items.length) => ({
  page: 1,
  pageSize: 25,
  total,
  items,
});
