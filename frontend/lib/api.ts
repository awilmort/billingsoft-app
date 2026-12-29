import {
  apiErrorBodySchema,
  embedTokenResponseSchema,
  type ExchangeEmbedSessionRequest,
  invitationPreviewSchema,
  invitationResponseSchema,
  checkoutQuoteResponseSchema,
  cardSubscriptionsResponseSchema,
  collectionHealthSchema,
  diagnosticsResponseSchema,
  eventLogResponseSchema,
  organizationDiagnosticSchema,
  packOrderResponseSchema,
  packQuoteResponseSchema,
  priceChangeSchema,
  priceChangesResponseSchema,
  ownChargesResponseSchema,
  payLinkResponseSchema,
  paymentMethodResponseSchema,
  providerEventsResponseSchema,
  providerLinkResponseSchema,
  billingOrganizationListResponseSchema,
  billingOrganizationSchema,
  billingOverviewSchema,
  billingRequestsResponseSchema,
  transferInstructionsResponseSchema,
  transferQuoteResponseSchema,
  transferReportedResponseSchema,
  billingPlansResponseSchema,
  billingSettingsResponseSchema,
  chargeDetailResponseSchema,
  chargeListResponseSchema,
  chargeSchema,
  generateChargeResponseSchema,
  paymentListResponseSchema,
  paymentResponseSchema,
  runBillingResponseSchema,
  apiKeyListResponseSchema,
  apiKeyResponseSchema,
  certificateListResponseSchema,
  certificationStateSchema,
  contingencyListResponseSchema,
  contingencyResponseSchema,
  certificateResponseSchema,
  createOrganizationResponseSchema,
  createdApiKeyResponseSchema,
  customerListResponseSchema,
  dashboardSchema,
  customerResponseSchema,
  documentListResponseSchema,
  documentPreviewResponseSchema,
  documentResponseSchema,
  healthResponseSchema,
  issueDocumentResponseSchema,
  meResponseSchema,
  onboardingResponseSchema,
  organizationSettingsResponseSchema,
  permissionCatalogResponseSchema,
  monitoringResponseSchema,
  platformContingencyListResponseSchema,
  platformMeResponseSchema,
  platformOnboardingListResponseSchema,
  platformOrganizationListResponseSchema,
  platformOrganizationResponseSchema,
  receivedDocumentListResponseSchema,
  receivedDocumentResponseSchema,
  sequenceListResponseSchema,
  setProgressSchema,
  signupResponseSchema,
  signedFileResponseSchema,
  organizationProviderSchema,
  partnerOrganizationListResponseSchema,
  partnerStatementResponseSchema,
  plansResponseSchema,
  subscriptionResponseSchema,
  simulationProgressSchema,
  sequenceResponseSchema,
  signingEventListResponseSchema,
  teamMemberResponseSchema,
  teamResponseSchema,
  totpSetupResponseSchema,
  webhookResponseSchema,
  webhookSecretResponseSchema,
  type BuyPackRequest,
  type CreatePriceChangeRequest,
  type GrantTermRequest,
  type StartCheckoutRequest,
  type ContactRequest,
  type ApproveTransferRequest,
  type LockOrganizationRequest,
  type RejectTransferRequest,
  type StartTransferRequest,
  type CreateOrganizationRequest,
  type CreateApiKeyRequest,
  type CustomerRequest,
  type CertificationMode,
  type CertificationSet,
  type CertificationStage,
  type ConfirmationKey,
  type CustomerStatus,
  type DecideRequest,
  type DeliveryTarget,
  type DocumentFilters,
  type ErrorCode,
  type FieldErrors,
  type HealthResponse,
  type InviteUserRequest,
  type IssueInvoiceRequest,
  type IssueNoteRequest,
  type AcceptInvitationRequest,
  type LoginRequest,
  type PasswordResetRequest,
  type SetWebhookRequest,
  type SignupRequest,
  type StartContingencyRequest,
  type ReceivedFilter,
  type RecordSequenceRequest,
  type UpdateMembershipRequest,
  type UpdateOrganizationSettingsRequest,
  type UploadCertificateRequest,
  type UpdateOrganizationRequest,
  type GenerateChargeRequest,
  type RecordPaymentRequest,
  type ReversePaymentRequest,
  type SetPlanPriceRequest,
  type UpdateBillingOrganizationRequest,
  type UpdateBillingSettingsRequest,
  type VoidChargeRequest,
} from '@billingsoft/shared';
import { z } from 'zod';

/** A failed API call: HTTP status plus the API's error code, message and per-field messages. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly fields?: FieldErrors,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Whether `error` is the API saying the session is missing or over. */
export function isUnauthenticated(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * The token of the embeddable component's session (BILLINGSOFT_ARCHITECTURE.md §6.5), once the page
 * has exchanged its one-time secret. It lives only here, in memory: the page that holds it is a
 * browsing context of its own (a frame, or a tab), so nothing else shares it, and it is never
 * written to storage, where it would outlast the session.
 */
let embedToken: string | undefined;

/** Makes every call of `api` this component's: to `/api/embed`, with the session's token. */
export function setEmbedToken(token: string | undefined): void {
  embedToken = token;
}

/**
 * Calls the API on this same origin (`/api/*`, forwarded by proxy.ts), with the header the API's
 * CSRF guard requires. A non-2xx answer becomes an `ApiError` from the shared error shape; one that
 * does not follow that shape keeps an empty message, for the caller to replace with its own.
 *
 * In the embeddable component the same paths are served under `/api/embed`, and the session's token
 * stands in for the dashboard's cookie.
 */
async function send(path: string, method: string, body?: unknown): Promise<Response> {
  const embedded = embedToken !== undefined;
  const res = await fetch(`/api${embedded ? '/embed' : ''}${path}`, {
    method,
    credentials: embedded ? 'omit' : 'same-origin',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      ...(embedToken !== undefined && { Authorization: `Bearer ${embedToken}` }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!res.ok) {
    const parsed = apiErrorBodySchema.safeParse(await readJson(res));
    if (parsed.success) {
      const { code, message, fields } = parsed.data.error;
      throw new ApiError(res.status, code, message, fields);
    }
    throw new ApiError(res.status, 'INTERNAL_ERROR', '');
  }
  return res;
}

/** A call whose 2xx body is validated with a shared schema, so contract drift fails loudly. */
async function sendForJson<T>(
  path: string,
  schema: z.ZodType<T>,
  method = 'GET',
  body?: unknown,
): Promise<T> {
  return schema.parse(await readJson(await send(path, method, body)));
}

/** A call answered with 204 and no body. */
async function sendForNothing(path: string, method: string, body?: unknown): Promise<void> {
  await send(path, method, body);
}

/**
 * A user-facing message for any error a call may throw: the API's own message when it sent one,
 * otherwise `fallback` (the caller's translated "something went wrong").
 */
export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/** Whether `error` is the API asking for the authenticator's code after a right password. */
export function needsTotpCode(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'TOTP_REQUIRED';
}

/** Two-step verification for the signed-in account, under `<base>/me/totp`. */
function totpCalls(base: string) {
  return {
    begin: () => sendForJson(`${base}/me/totp`, totpSetupResponseSchema, 'POST'),
    confirm: (code: string) => sendForNothing(`${base}/me/totp/confirm`, 'POST', { code }),
    disable: (password: string) => sendForNothing(`${base}/me/totp/disable`, 'POST', { password }),
  };
}

export type TotpCalls = ReturnType<typeof totpCalls>;

const customerPath = (id: string) => `/customers/${encodeURIComponent(id)}`;
const documentPath = (id: string) => `/documents/${encodeURIComponent(id)}`;

/** Where the browser opens a document's printed representation or downloads its XML. */
export const documentFileUrl = (id: string, file: 'pdf' | 'xml') =>
  `/api${documentPath(id)}/${file}`;

/**
 * Where the browser opens the printed representation of a document of the certification
 * simulation: the wizard's own route, since certifying does not include reading documents.
 */
export const certificationDocumentPdfUrl = (id: string) =>
  `/api/certification/documents/${encodeURIComponent(id)}/pdf`;

/** Where the browser listens for the status changes of the Organization's documents (SSE). */
export const documentEventsUrl = '/api/documents/events';

/** `filters`' query string, without the parameters left empty. */
function filterParams(filters: DocumentFilters): URLSearchParams {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(filters)) {
    if (value) params.set(name, String(value));
  }
  return params;
}

/** Where the browser downloads the documents `filters` select, as CSV. */
export const documentsExportUrl = (filters: DocumentFilters) => {
  const params = filterParams(filters).toString();
  return `/api/documents/export${params && `?${params}`}`;
};

/** The customers' list query: a page, optionally of one status, optionally matching `q`. */
export interface CustomerQuery {
  page: number;
  status?: CustomerStatus;
  q?: string;
}

function customerListPath({ page, status, q }: CustomerQuery): string {
  const params = new URLSearchParams({ page: String(page) });
  if (status) params.set('status', status);
  if (q) params.set('q', q);
  return `/customers?${params.toString()}`;
}

/** Where the browser downloads a signed document of a certification test set. */
export const certificationFileUrl = (
  set: CertificationSet,
  kind: 'ecf' | 'rfce' | 'consumer' | 'acecf',
  key: string,
) => `/api/certification/sets/${set}/documents/${kind}/${encodeURIComponent(key)}/xml`;

const receivedPath = (id: string) => `/received/${encodeURIComponent(id)}`;

/** Where the browser opens a received document's print, or downloads its XML or acknowledgment. */
export const receivedFileUrl = (id: string, file: 'pdf' | 'xml' | 'acknowledgment') =>
  `/api${receivedPath(id)}/${file}`;

/** The inbox's query: a page, optionally of one decision state, optionally matching `q`. */
export interface ReceivedQuery {
  page: number;
  filter?: ReceivedFilter;
  q?: string;
}

function receivedListPath({ page, filter, q }: ReceivedQuery): string {
  const params = new URLSearchParams({ page: String(page) });
  if (filter) params.set('filter', filter);
  if (q) params.set('q', q);
  return `/received?${params.toString()}`;
}

/**
 * `POST /api/embed/exchange`: the embeddable component's page trades the one-time secret of its URL
 * for the session's token. The only call that needs no token: it is made before one is set.
 */
export const exchangeEmbedSession = (request: ExchangeEmbedSessionRequest) =>
  sendForJson('/embed/exchange', embedTokenResponseSchema, 'POST', request);

/** The dashboard's API (app.billingsoft.net). */
export const api = {
  login: (request: LoginRequest) => sendForNothing('/auth/login', 'POST', request),
  logout: () => sendForNothing('/auth/logout', 'POST'),
  me: () => sendForJson('/me', meResponseSchema),
  totp: totpCalls(''),
  selectOrganization: (organizationId: string) =>
    sendForNothing('/auth/active-organization', 'POST', { organizationId }),
  permissionCatalog: () => sendForJson('/permissions', permissionCatalogResponseSchema),
  requestPasswordReset: (request: PasswordResetRequest) =>
    sendForNothing('/auth/password-reset', 'POST', request),
  /** What an invitation's e-mailed link is about (public: whoever holds the link). */
  invitation: (token: string) =>
    sendForJson(`/auth/invitation?token=${encodeURIComponent(token)}`, invitationPreviewSchema),
  acceptInvitation: (request: AcceptInvitationRequest) =>
    sendForNothing('/auth/invitation/accept', 'POST', request),
  confirmPasswordReset: (token: string, newPassword: string) =>
    sendForNothing('/auth/password-reset/confirm', 'POST', { token, newPassword }),
  confirmAccountSetup: (token: string, newPassword: string) =>
    sendForNothing('/auth/account-setup/confirm', 'POST', { token, newPassword }),
  requestEmailVerification: () => sendForNothing('/auth/email-verification', 'POST'),
  confirmEmailVerification: (token: string) =>
    sendForNothing('/auth/email-verification/confirm', 'POST', { token }),
  customers: (query: CustomerQuery) =>
    sendForJson(customerListPath(query), customerListResponseSchema),
  customer: (id: string) => sendForJson(customerPath(id), customerResponseSchema),
  createCustomer: (request: CustomerRequest) =>
    sendForJson('/customers', customerResponseSchema, 'POST', request),
  updateCustomer: (id: string, request: CustomerRequest) =>
    sendForJson(customerPath(id), customerResponseSchema, 'PUT', request),
  setCustomerActive: (id: string, isActive: boolean) =>
    sendForJson(customerPath(id), customerResponseSchema, 'PATCH', { isActive }),
  sequences: () => sendForJson('/sequences', sequenceListResponseSchema),
  recordSequence: (request: RecordSequenceRequest) =>
    sendForJson('/sequences', sequenceResponseSchema, 'POST', request),
  documents: (page: number, filters: DocumentFilters = {}) => {
    const params = filterParams(filters);
    params.set('page', String(page));
    return sendForJson(`/documents?${params.toString()}`, documentListResponseSchema);
  },
  document: (id: string) => sendForJson(documentPath(id), documentResponseSchema),
  issueInvoice: (request: IssueInvoiceRequest) =>
    sendForJson('/invoices', issueDocumentResponseSchema, 'POST', request),
  issueNote: (id: string, request: IssueNoteRequest) =>
    sendForJson(`${documentPath(id)}/notes`, issueDocumentResponseSchema, 'POST', request),
  previewInvoice: (request: IssueInvoiceRequest) =>
    sendForJson('/invoices/preview', documentPreviewResponseSchema, 'POST', request),
  previewNote: (id: string, request: IssueNoteRequest) =>
    sendForJson(
      `${documentPath(id)}/notes/preview`,
      documentPreviewResponseSchema,
      'POST',
      request,
    ),
  submitDocument: (id: string) =>
    sendForJson(`${documentPath(id)}/submit`, documentResponseSchema, 'POST'),
  certificates: () => sendForJson('/certificates', certificateListResponseSchema),
  uploadCertificate: (request: UploadCertificateRequest) =>
    sendForJson('/certificates', certificateResponseSchema, 'POST', request),
  receivedDocuments: (query: ReceivedQuery) =>
    sendForJson(receivedListPath(query), receivedDocumentListResponseSchema),
  receivedDocument: (id: string) => sendForJson(receivedPath(id), receivedDocumentResponseSchema),
  decide: (id: string, request: DecideRequest) =>
    sendForJson(`${receivedPath(id)}/decision`, receivedDocumentResponseSchema, 'POST', request),
  retryDelivery: (id: string, target: DeliveryTarget) =>
    sendForJson(
      `${receivedPath(id)}/deliveries/${target}/retry`,
      receivedDocumentResponseSchema,
      'POST',
    ),
  contingencies: () => sendForJson('/contingencies', contingencyListResponseSchema),
  startContingency: (request: StartContingencyRequest) =>
    sendForJson('/contingencies', contingencyResponseSchema, 'POST', request),
  endContingency: (id: string) =>
    sendForJson(`/contingencies/${encodeURIComponent(id)}/end`, contingencyResponseSchema, 'POST'),
  regularizeContingency: (id: string) =>
    sendForJson(
      `/contingencies/${encodeURIComponent(id)}/regularize`,
      contingencyResponseSchema,
      'POST',
    ),
  onboarding: () => sendForJson('/onboarding', onboardingResponseSchema),
  certification: () => sendForJson('/certification', certificationStateSchema),
  startCertification: (mode: CertificationMode) =>
    sendForJson('/certification/start', certificationStateSchema, 'POST', { mode }),
  setCertificationMode: (mode: CertificationMode) =>
    sendForJson('/certification/mode', certificationStateSchema, 'PUT', { mode }),
  saveCertificationPortalPassword: (password: string) =>
    sendForJson('/certification/automation/password', certificationStateSchema, 'PUT', {
      password,
    }),
  startCertificationAutomation: () =>
    sendForJson('/certification/automation/start', certificationStateSchema, 'POST'),
  pauseCertificationAutomation: () =>
    sendForJson('/certification/automation/pause', certificationStateSchema, 'POST'),
  confirmCertificationStep: (key: ConfirmationKey, done: boolean) =>
    sendForJson(`/certification/confirmations/${key}`, certificationStateSchema, 'PUT', { done }),
  markCertificationStage: (stage: CertificationStage, done: boolean) =>
    sendForJson(`/certification/stages/${stage}`, certificationStateSchema, 'PUT', { done }),
  signCertificationFile: (kind: 'application' | 'declaration', xml: string) =>
    sendForJson(`/certification/sign/${kind}`, signedFileResponseSchema, 'POST', { xml }),
  importCertificationSet: (set: CertificationSet, xlsx: string) =>
    sendForJson(`/certification/sets/${set}`, setProgressSchema, 'POST', { xlsx }),
  advanceCertificationSet: (set: CertificationSet) =>
    sendForJson(`/certification/sets/${set}/advance`, setProgressSchema, 'POST'),
  advanceCertificationSimulation: (retry: boolean) =>
    sendForJson('/certification/simulation/advance', simulationProgressSchema, 'POST', { retry }),
  apiKeys: () => sendForJson('/api-keys', apiKeyListResponseSchema),
  createApiKey: (request: CreateApiKeyRequest) =>
    sendForJson('/api-keys', createdApiKeyResponseSchema, 'POST', request),
  revokeApiKey: (id: string) =>
    sendForJson(`/api-keys/${encodeURIComponent(id)}/revoke`, apiKeyResponseSchema, 'POST'),
  webhook: () => sendForJson('/webhook', webhookResponseSchema),
  setWebhook: (request: SetWebhookRequest) =>
    sendForJson('/webhook', webhookSecretResponseSchema, 'PUT', request),
  rotateWebhookSecret: () =>
    sendForJson('/webhook/rotate-secret', webhookSecretResponseSchema, 'POST'),
  dashboard: () => sendForJson('/dashboard', dashboardSchema),
  subscription: () => sendForJson('/subscription', subscriptionResponseSchema),
  /** The partner that manages the Organization, and those that ask to. */
  provider: () => sendForJson('/provider', organizationProviderSchema),
  approveProvider: (requestId: string) =>
    sendForNothing(`/provider/requests/${encodeURIComponent(requestId)}/approve`, 'POST'),
  rejectProvider: (requestId: string) =>
    sendForNothing(`/provider/requests/${encodeURIComponent(requestId)}/reject`, 'POST'),
  unlinkProvider: () => sendForNothing('/provider', 'DELETE'),
  partnerStatement: () => sendForJson('/partner/statement', partnerStatementResponseSchema),
  partnerOrganizations: (page: number) =>
    sendForJson(`/partner/organizations?page=${page}`, partnerOrganizationListResponseSchema),
  /** The plans and their prices, as BillingSoft publishes them now. */
  publicPlans: () => sendForJson('/public/plans', plansResponseSchema),
  /** The card the Organization keeps on file for its subscription (HandyPay). */
  paymentMethod: () => sendForJson('/subscription/payment-method', paymentMethodResponseSchema),
  /** What subscribing to a plan costs and when it renews, before the Organization commits. */
  checkoutQuote: (query: { plan?: string; billingInterval?: string; priceChange?: boolean }) =>
    sendForJson(
      `/subscription/payment-method/quote${queryOf({ ...query, priceChange: query.priceChange ? 'true' : undefined })}`,
      checkoutQuoteResponseSchema,
    ),
  /** Where to send the Organization to subscribe by card: it has accepted the terms. */
  startCardCheckout: (request: StartCheckoutRequest) =>
    sendForJson(
      '/subscription/payment-method/checkout',
      providerLinkResponseSchema,
      'POST',
      request,
    ),
  /** What `quantity` more transactions cost. */
  packQuote: (quantity: number) =>
    sendForJson(`/subscription/packs/quote?quantity=${quantity}`, packQuoteResponseSchema),
  /** Whether a purchase of transactions has been paid and credited. */
  packOrder: (orderId: string) =>
    sendForJson(`/subscription/packs/${encodeURIComponent(orderId)}`, packOrderResponseSchema),
  /** Where to send the Organization to pay for transactions. */
  buyPack: (request: BuyPackRequest) =>
    sendForJson('/subscription/packs', providerLinkResponseSchema, 'POST', request),
  /** Where to send the money and the receipt when paying by transfer; whether it is offered. */
  transferInstructions: () =>
    sendForJson('/subscription/transfer', transferInstructionsResponseSchema),
  /** What subscribing to a plan by transfer costs: the price and ITBIS, no card fee. */
  transferQuote: (query: { plan?: string; billingInterval?: string }) =>
    sendForJson(`/subscription/transfer/quote${queryOf(query)}`, transferQuoteResponseSchema),
  /** Subscribes to the plan to pay by transfer, and says the first payment was made. */
  startTransfer: (request: StartTransferRequest) =>
    sendForJson('/subscription/transfer', transferReportedResponseSchema, 'POST', request),
  /** Says a charge was paid by transfer: an operator confirms it. */
  reportTransfer: (chargeId: string) =>
    sendForJson(
      `/subscription/charges/${encodeURIComponent(chargeId)}/transfer`,
      transferReportedResponseSchema,
      'POST',
    ),
  /** The Organization accepts the terms and conditions in force. */
  acceptTerms: () => sendForNothing('/subscription/terms', 'POST', { acceptTerms: true }),
  /** HandyPay's page to update the card, see invoices or cancel. */
  cardPortal: () =>
    sendForJson('/subscription/payment-method/portal', providerLinkResponseSchema, 'POST'),
  /** Takes the card off: the subscription stays, and its renewals are paid with a link. */
  stopAutoCharge: () => sendForNothing('/subscription/payment-method', 'DELETE'),
  /** Cancels the subscription: it works to the end of the paid term and is never charged again. */
  cancelSubscription: () => sendForNothing('/subscription/cancel', 'POST'),
  /** Takes the cancellation back while the paid term still runs. */
  resumeSubscription: () => sendForNothing('/subscription/resume', 'POST'),
  /** Asks to cancel, for a plan BillingSoft bills by hand; withdrawn with `withdrawCancellation`. */
  requestCancellation: () => sendForNothing('/subscription/cancellation-request', 'POST'),
  withdrawCancellation: () => sendForNothing('/subscription/cancellation-request', 'DELETE'),
  /** Asks for a custom plan of `transactions` a month; withdrawn with `withdrawCustomPlanRequest`. */
  requestCustomPlan: (transactions: number) =>
    sendForNothing('/subscription/custom-plan-request', 'POST', { transactions }),
  withdrawCustomPlanRequest: () => sendForNothing('/subscription/custom-plan-request', 'DELETE'),
  /** A partner ends its trial by starting to pay. */
  startPaying: () => sendForJson('/subscription/start-paying', subscriptionResponseSchema, 'POST'),
  /** The Organization's own charges, newest first. */
  ownCharges: () => sendForJson('/subscription/charges', ownChargesResponseSchema),
  /** Where to send the Organization to pay a charge by card. */
  payOwnCharge: (chargeId: string) =>
    sendForJson(
      `/subscription/charges/${encodeURIComponent(chargeId)}/pay`,
      providerLinkResponseSchema,
      'POST',
    ),
  organizationSettings: () => sendForJson('/organization', organizationSettingsResponseSchema),
  updateOrganizationSettings: (request: UpdateOrganizationSettingsRequest) =>
    sendForJson('/organization', organizationSettingsResponseSchema, 'PUT', request),
  team: () => sendForJson('/users', teamResponseSchema),
  inviteUser: (request: InviteUserRequest) =>
    sendForJson('/users', invitationResponseSchema, 'POST', request),
  revokeInvitation: (invitationId: string) =>
    sendForNothing(`/users/invitations/${encodeURIComponent(invitationId)}`, 'DELETE'),
  updateMember: (userId: string, request: UpdateMembershipRequest) =>
    sendForJson(`/users/${encodeURIComponent(userId)}`, teamMemberResponseSchema, 'PATCH', request),
  signingEvents: (page: number) =>
    sendForJson(`/certificates/signing-events?page=${page}`, signingEventListResponseSchema),
};

const organizationPath = (id: string) => `/platform/organizations/${encodeURIComponent(id)}`;

const BILLING = '/platform/billing';

/** `params` as a query string, without the ones left empty. */
function queryOf(params: Record<string, string | number | boolean | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '' && value !== false) query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `?${text}` : '';
}

/** Where the browser opens or downloads the e-CF a payment issued. */
export const paymentEcfUrl = (paymentId: string, file: 'pdf' | 'xml') =>
  `/api${BILLING}/payments/${encodeURIComponent(paymentId)}/ecf/${file}`;

const chargeResponseSchema = z.object({ charge: chargeSchema });
const billingOrganizationResponseSchema = z.object({ organization: billingOrganizationSchema });

/** The admin console's API (admin.billingsoft.net). */
export const platformApi = {
  login: (request: LoginRequest) => sendForNothing('/platform/auth/login', 'POST', request),
  logout: () => sendForNothing('/platform/auth/logout', 'POST'),
  me: () => sendForJson('/platform/me', platformMeResponseSchema),
  totp: totpCalls('/platform'),
  onboarding: () => sendForJson('/platform/onboarding', platformOnboardingListResponseSchema),
  monitoring: () => sendForJson('/platform/monitoring', monitoringResponseSchema),
  contingencies: () =>
    sendForJson('/platform/contingencies', platformContingencyListResponseSchema),
  organizations: () =>
    sendForJson('/platform/organizations', platformOrganizationListResponseSchema),
  organization: (id: string) =>
    sendForJson(organizationPath(id), platformOrganizationResponseSchema),
  createOrganization: (request: CreateOrganizationRequest) =>
    sendForJson('/platform/organizations', createOrganizationResponseSchema, 'POST', request),
  updateOrganization: (id: string, changes: UpdateOrganizationRequest) =>
    sendForJson(organizationPath(id), platformOrganizationResponseSchema, 'PATCH', changes),
  organizationSubscription: (id: string) =>
    sendForJson(`${organizationPath(id)}/subscription`, subscriptionResponseSchema),
  /** Where the Organization's DGII certification stands, as its own wizard reads it. */
  organizationCertification: (id: string) =>
    sendForJson(`${organizationPath(id)}/certification`, certificationStateSchema),
  partnerStatement: (id: string) =>
    sendForJson(`${organizationPath(id)}/statement`, partnerStatementResponseSchema),

  // Billing: what BillingSoft charges its Organizations (BILLINGSOFT_ARCHITECTURE.md §4.6).
  billingOverview: () => sendForJson(`${BILLING}/overview`, billingOverviewSchema),
  billingRequests: () => sendForJson(`${BILLING}/requests`, billingRequestsResponseSchema),
  billingPlans: () => sendForJson(`${BILLING}/plans`, billingPlansResponseSchema),
  setBillingPlanPrice: (plan: string, request: SetPlanPriceRequest) =>
    sendForJson(`${BILLING}/plans/${plan}`, billingPlansResponseSchema, 'PUT', request),
  billingSettings: () => sendForJson(`${BILLING}/settings`, billingSettingsResponseSchema),
  saveBillingSettings: (request: UpdateBillingSettingsRequest) =>
    sendForJson(`${BILLING}/settings`, billingSettingsResponseSchema, 'PUT', request),
  charges: (filters: {
    status?: string;
    period?: string;
    overdue?: boolean;
    organizationId?: string;
    page?: number;
  }) => sendForJson(`${BILLING}/charges${queryOf(filters)}`, chargeListResponseSchema),
  charge: (id: string) =>
    sendForJson(`${BILLING}/charges/${encodeURIComponent(id)}`, chargeDetailResponseSchema),
  generateCharge: (request: GenerateChargeRequest) =>
    sendForJson(`${BILLING}/charges/generate`, generateChargeResponseSchema, 'POST', request),
  /** The transfer an Organization said it made is found in the bank: its payment is recorded. */
  approveTransfer: (id: string, request: ApproveTransferRequest) =>
    sendForJson(
      `${BILLING}/transfers/${encodeURIComponent(id)}/approve`,
      paymentResponseSchema,
      'POST',
      request,
    ),
  /** It is not in the bank: the Organization is told why. */
  rejectTransfer: (id: string, request: RejectTransferRequest) =>
    sendForNothing(`${BILLING}/transfers/${encodeURIComponent(id)}/reject`, 'POST', request),
  /** An operator locks an Organization that does not pay, with what they found. */
  lockOrganization: (id: string, request: LockOrganizationRequest) =>
    sendForJson(
      `${BILLING}/organizations/${encodeURIComponent(id)}/lock`,
      billingOrganizationResponseSchema,
      'POST',
      request,
    ),
  unlockOrganization: (id: string) =>
    sendForJson(
      `${BILLING}/organizations/${encodeURIComponent(id)}/lock`,
      billingOrganizationResponseSchema,
      'DELETE',
    ),
  runBilling: () => sendForJson(`${BILLING}/charges/run`, runBillingResponseSchema, 'POST'),
  voidCharge: (id: string, request: VoidChargeRequest) =>
    sendForJson(
      `${BILLING}/charges/${encodeURIComponent(id)}/void`,
      chargeResponseSchema,
      'POST',
      request,
    ),
  /** A card payment link for a charge, emailed to the Organization unless `email` is false. */
  payLink: (id: string, email = true) =>
    sendForJson(
      `${BILLING}/charges/${encodeURIComponent(id)}/pay-link`,
      payLinkResponseSchema,
      'POST',
      { email },
    ),
  collectionEvents: () =>
    sendForJson(`${BILLING}/collections/events`, providerEventsResponseSchema),
  collectionHealth: () => sendForJson(`${BILLING}/collections/health`, collectionHealthSchema),
  /** The checks of whether HandyPay and BillingSoft agree, run now. */
  collectionDiagnostics: () =>
    sendForJson(`${BILLING}/collections/diagnostics`, diagnosticsResponseSchema),
  /** The log of every delivery from HandyPay, newest first, optionally filtered. */
  collectionEventLog: (filter: { status?: string; type?: string; before?: string } = {}) => {
    const query = new URLSearchParams(
      Object.entries(filter).filter((entry): entry is [string, string] => !!entry[1]),
    ).toString();
    return sendForJson(
      `${BILLING}/collections/events/log${query ? `?${query}` : ''}`,
      eventLogResponseSchema,
    );
  },
  cardSubscriptions: () =>
    sendForJson(`${BILLING}/collections/subscriptions`, cardSubscriptionsResponseSchema),
  /** One Organization's subscription at both ends, asking HandyPay now. */
  organizationDiagnostic: (id: string) =>
    sendForJson(
      `${BILLING}/collections/organizations/${encodeURIComponent(id)}`,
      organizationDiagnosticSchema,
    ),
  /** An operator looked at an event that could not be applied: it stops counting as a problem. */
  reviewCollectionEvent: (id: string) =>
    sendForNothing(`${BILLING}/collections/events/${encodeURIComponent(id)}/review`, 'POST'),
  notifyCharge: (id: string) =>
    sendForJson(
      `${BILLING}/charges/${encodeURIComponent(id)}/notify`,
      chargeResponseSchema,
      'POST',
    ),
  recordPayment: (chargeId: string, request: RecordPaymentRequest) =>
    sendForJson(
      `${BILLING}/charges/${encodeURIComponent(chargeId)}/payments`,
      paymentResponseSchema,
      'POST',
      request,
    ),
  payments: (filters: { status?: string; ecf?: string; page?: number }) =>
    sendForJson(`${BILLING}/payments${queryOf(filters)}`, paymentListResponseSchema),
  issuePaymentEcf: (id: string) =>
    sendForJson(`${BILLING}/payments/${encodeURIComponent(id)}/ecf`, paymentResponseSchema, 'POST'),
  emailPaymentEcf: (id: string) =>
    sendForJson(
      `${BILLING}/payments/${encodeURIComponent(id)}/ecf/email`,
      paymentResponseSchema,
      'POST',
    ),
  reversePayment: (id: string, request: ReversePaymentRequest) =>
    sendForJson(
      `${BILLING}/payments/${encodeURIComponent(id)}/reverse`,
      paymentResponseSchema,
      'POST',
      request,
    ),
  priceChanges: () => sendForJson(`${BILLING}/price-changes`, priceChangesResponseSchema),
  createPriceChange: (request: CreatePriceChangeRequest) =>
    sendForJson(
      `${BILLING}/price-changes`,
      z.object({ change: priceChangeSchema }),
      'POST',
      request,
    ),
  cancelPriceChange: (id: string) =>
    sendForNothing(`${BILLING}/price-changes/${encodeURIComponent(id)}`, 'DELETE'),
  grantTerm: (id: string, request: GrantTermRequest) =>
    sendForJson(
      `${BILLING}/organizations/${encodeURIComponent(id)}/grant`,
      billingOrganizationResponseSchema,
      'POST',
      request,
    ),
  billingOrganizations: (filters: { q?: string; page?: number }) =>
    sendForJson(
      `${BILLING}/organizations${queryOf(filters)}`,
      billingOrganizationListResponseSchema,
    ),
  updateBillingOrganization: (id: string, request: UpdateBillingOrganizationRequest) =>
    sendForJson(
      `${BILLING}/organizations/${encodeURIComponent(id)}`,
      billingOrganizationResponseSchema,
      'PATCH',
      request,
    ),
};

/** The marketing site's calls (billingsoft.net): the contact form and the free-trial sign-up. */
export const marketingApi = {
  contact: (request: ContactRequest) => sendForNothing('/contact', 'POST', request),
  signup: (request: SignupRequest) => sendForJson('/signup', signupResponseSchema, 'POST', request),
};

/**
 * `GET /api/health`. A 503 still carries a valid (degraded) body, so it is read rather than thrown.
 */
export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch('/api/health', {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!res.ok && res.status !== 503) {
    throw new Error(`Health check failed with status ${res.status}`);
  }
  return healthResponseSchema.parse(await res.json());
}
