/** The card on file and whether cards are on (`/api/subscription/payment-method`). */
export const PAYMENT_METHOD_QUERY_KEY = ['subscription', 'payment-method'] as const;

/** The Organization's own charges (`/api/subscription/charges`). */
export const CHARGES_QUERY_KEY = ['subscription', 'charges'] as const;

/** The partner that manages the Organization, and those that ask to (`/api/provider`). */
export const PROVIDER_QUERY_KEY = ['provider'] as const;

/** Where to send a transfer and its receipt (`/api/subscription/transfer`). */
export const TRANSFER_INSTRUCTIONS_QUERY_KEY = ['subscription', 'transfer'] as const;
