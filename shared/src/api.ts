import { z } from 'zod';
import { dgiiEnvironmentSchema, ECF_TYPES, ecfTypeSchema, type EcfType } from './dgii';
import {
  checkTypeRules,
  decimalSchema,
  documentAmountsSchema,
  documentDetailSchema,
  documentFields,
  documentTotalsSchema,
} from './documents';
import { ecfEmailSchema, ecfTextSchema, otherCurrencySchema } from './ecf';
import { ECF_TYPE_RULES, MODIFICATIONS, type Modification } from './ecfTypes';
import { blankToAbsent } from './forms';
import { onboardingChecklistSchema } from './onboarding';
import { certificationStatusSchema } from './partner';
import { rncSchema } from './platform';

/**
 * Contracts of the public API, `https://api.billingsoft.net/v1` (implementation plan 11;
 * BILLINGSOFT_ARCHITECTURE.md §6), and of the dashboard screens that manage it. Everything an
 * integrator sends or receives is defined here, and the published OpenAPI document is generated
 * from these schemas, so documentation cannot drift from behavior.
 */

/** Mandatory on every request that creates a document (BILLINGSOFT_ARCHITECTURE.md §6.1). */
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';

/**
 * The integrator's own identifier for a document (a POS ticket or order number): kept with it,
 * returned with it, and searchable (`GET /v1/documents?externalRef=`), so a ticket whose answer was
 * lost is found without issuing it twice.
 */
export const documentExternalRefSchema = z
  .string()
  .trim()
  .min(1, 'Indique el identificador.')
  .max(100, 'El identificador no puede pasar de 100 caracteres.');
export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(1, 'Send an Idempotency-Key header.')
  .max(255, 'The Idempotency-Key header can be at most 255 characters.');

/** The routes that issue documents, and the types each admits (`default`: when `type` is left out). */
export const DOCUMENT_ROUTES = {
  invoices: { types: ['31', '32'], default: undefined },
  'credit-notes': { types: ['34'], default: '34' },
  'debit-notes': { types: ['33'], default: '33' },
  other: { types: ['41', '43', '44', '45', '46', '47'], default: undefined },
} as const satisfies Record<string, { types: readonly EcfType[]; default: EcfType | undefined }>;
export type DocumentRoute = keyof typeof DOCUMENT_ROUTES;

const modificationKeys = Object.keys(MODIFICATIONS) as [Modification, ...Modification[]];

/** The counterparty (`Comprador`); on a purchase (41), the seller. */
export const apiBuyerSchema = z.object({
  name: ecfTextSchema(150, 'Ingrese el nombre o la razón social.'),
  rnc: blankToAbsent(rncSchema),
  /** A foreigner's identification, instead of an RNC. */
  foreignId: blankToAbsent(ecfTextSchema(20, 'Ingrese la identificación.')),
  email: blankToAbsent(ecfEmailSchema),
  address: blankToAbsent(ecfTextSchema(100, 'Ingrese la dirección.')),
});

/** The document a note modifies or a replacement supersedes (`InformacionReferencia`). */
export const apiReferenceSchema = z.object({
  /** Its NCF: electronic or paper. */
  ncf: z.string().trim().min(1, 'Indique el NCF.'),
  /** Its issue date, `YYYY-MM-DD`. */
  issuedOn: z.iso.date('Ingrese una fecha válida.'),
  modification: z.enum(modificationKeys),
  reason: blankToAbsent(ecfTextSchema(90, 'Indique el motivo.')),
});

/**
 * The payload of every `POST /v1/{invoices,credit-notes,debit-notes,other}`: the internal model
 * every type is issued from (BILLINGSOFT_ARCHITECTURE.md §3.2), validated against the type's
 * rules. Dated today; the issuer is the Organization; the e-NCF comes from its ranges.
 */
export const apiDocumentRequestSchema = (route: DocumentRoute) =>
  documentRequestSchema(DOCUMENT_ROUTES[route]);

/**
 * The payload of `POST /v1/documents/preview`: any type, so the same body a point of sale will
 * issue can be previewed first. `type` is required.
 */
export const apiDocumentPreviewRequestSchema = documentRequestSchema({
  types: ECF_TYPES,
  default: undefined,
});

function documentRequestSchema({
  types,
  default: defaultType,
}: {
  types: readonly EcfType[];
  default: EcfType | undefined;
}) {
  const typeSchema = z.enum(types as readonly [EcfType, ...EcfType[]], {
    error: `type must be one of ${types.join(', ')}.`,
  });
  return z
    .object({
      type: defaultType ? typeSchema.default(defaultType) : typeSchema,
      buyer: apiBuyerSchema.optional(),
      reference: apiReferenceSchema.optional(),
      /** Your identifier for it (the POS ticket number): see `GET /v1/documents?externalRef=`. */
      externalRef: blankToAbsent(documentExternalRefSchema),
      /**
       * The `totals.total` you charged or showed: when BillingSoft's differs, nothing is issued and
       * the answer is 409 `TOTAL_MISMATCH` with its totals. In the other currency, and compared with
       * `otherCurrency.totals.total`, when `currency.amountsIn` is `currency`.
       */
      expectedTotal: blankToAbsent(decimalSchema(2, 'Ingrese un monto con hasta 2 decimales.')),
      ...documentFields,
    })
    .superRefine((document, ctx) => {
      checkTypeRules(document, ctx);
      const rules = ECF_TYPE_RULES[document.type];
      const issue = (path: string, message: string) =>
        ctx.addIssue({ code: 'custom', path: [path], message });
      if (rules.buyer.presence === 'required' && !document.buyer) {
        issue('buyer', `A type ${document.type} document needs a buyer.`);
      } else if (rules.buyer.presence === 'forbidden' && document.buyer) {
        issue('buyer', `A type ${document.type} document has no buyer.`);
      }
      if (rules.reference.presence === 'required' && !document.reference) {
        issue('reference', `A type ${document.type} document references the one it modifies.`);
      }
    });
}
export type ApiDocumentRequest = z.output<ReturnType<typeof apiDocumentRequestSchema>>;

/**
 * 201: the document is issued and signed at once. A repeated `Idempotency-Key` answers the original
 * status and body, with an `Idempotent-Replayed: true` header.
 */
export const apiDocumentResponseSchema = z.object({
  documentId: z.string(),
  encf: z.string(),
  type: ecfTypeSchema,
  /** `signed` (not sent yet), `in_process`, `accepted`, `conditionally_accepted`, `rejected`… */
  status: documentDetailSchema.shape.status,
  trackId: z.string().optional(),
  /** Why DGII did not take it yet; the document stays `signed` and is sent again. */
  dgiiError: z.string().optional(),
  /** What you sent as `externalRef`. */
  externalRef: z.string().optional(),
  /** `MontoTotal`, DOP. */
  total: z.string(),
  /** What the total is made of, with the legal tip apart: DOP. */
  totals: documentTotalsSchema,
  /** Each line's amount, with its discount and surcharge, and each global adjustment: DOP. */
  ...documentAmountsSchema.shape,
  /** The amounts in the other currency, when the request stated one (`currency`). */
  otherCurrency: otherCurrencySchema.optional(),
  /** Printed under the QR code. */
  securityCode: z.string(),
  /**
   * What the QR code holds. With `encf`, `total` and `securityCode` it is all a receipt needs; the
   * rest of what a print shows is `GET /v1/documents/{id}/print`.
   */
  qrUrl: z.string(),
});
export type ApiDocumentResponse = z.infer<typeof apiDocumentResponseSchema>;

/** `POST /v1/sequences/annul`. */
export const annulSequencesRequestSchema = z.object({
  ranges: z
    .array(
      z.object({
        documentType: ecfTypeSchema,
        from: z.number().int().min(1),
        to: z.number().int().min(1),
      }),
    )
    .min(1)
    .max(100),
});
export type AnnulSequencesRequest = z.infer<typeof annulSequencesRequestSchema>;

export const annulSequencesResponseSchema = z.object({
  /** How many numbers were cancelled. */
  count: z.number(),
  /** `confirmed`, or `needs_review` when DGII's answer was not an unambiguous confirmation. */
  outcome: z.string(),
  fileName: z.string(),
});
export type AnnulSequencesResponse = z.infer<typeof annulSequencesResponseSchema>;

/** `GET /v1/config/test` — whether the key works, for which Organization, and what it can do. */
export const apiConfigTestResponseSchema = z.object({
  organization: z.object({ rnc: z.string(), razonSocial: z.string() }),
  environment: z.string(),
  certificate: z.enum(['valid', 'expiring', 'expired', 'not_yet_valid', 'none']),
  /** Types with an e-NCF range that can number documents now. */
  usableTypes: z.array(ecfTypeSchema),
});
export type ApiConfigTestResponse = z.infer<typeof apiConfigTestResponseSchema>;

/** `GET /v1/directory?rnc=` — an electronic issuer's entry in DGII's directory. */
export const apiDirectoryResponseSchema = z.object({
  rnc: z.string(),
  name: z.string(),
  receptionUrl: z.string().optional(),
  approvalUrl: z.string().optional(),
  authenticationUrl: z.string().optional(),
});
export type ApiDirectoryResponse = z.infer<typeof apiDirectoryResponseSchema>;

/**
 * `GET /v1/onboarding` — whether the Organization can issue in production: the checklist (profile,
 * certificate, sequences, directory, first document) and where DGII's certification stands. The
 * Organization issues fiscally valid documents only once `certification` is `certified`.
 */
export const apiOnboardingResponseSchema = z.object({
  environment: dgiiEnvironmentSchema,
  certification: certificationStatusSchema,
  onboarding: onboardingChecklistSchema,
});
export type ApiOnboardingResponse = z.infer<typeof apiOnboardingResponseSchema>;

/** `GET /v1/documents/:id` — the document with DGII's answers. */
export const apiDocumentDetailResponseSchema = z.object({ document: documentDetailSchema });

// ── API keys (dashboard: /api/api-keys) ─────────────────────────────────────────────────────────

export const createApiKeyRequestSchema = z.object({
  name: z.string().trim().min(1, 'Ingrese un nombre.').max(80, 'El nombre es demasiado largo.'),
});
export type CreateApiKeyRequest = z.input<typeof createApiKeyRequestSchema>;

export const apiKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The visible start of the key, to tell keys apart: the rest is never stored. */
  prefix: z.string(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().optional(),
  revokedAt: z.iso.datetime().optional(),
});
export type ApiKey = z.infer<typeof apiKeySchema>;

export const apiKeyListResponseSchema = z.object({ keys: z.array(apiKeySchema) });
export type ApiKeyListResponse = z.infer<typeof apiKeyListResponseSchema>;

/** 201: `key` is shown this once; only its hash is kept. */
export const createdApiKeyResponseSchema = z.object({ apiKey: apiKeySchema, key: z.string() });
export type CreatedApiKeyResponse = z.infer<typeof createdApiKeyResponseSchema>;

export const apiKeyResponseSchema = z.object({ apiKey: apiKeySchema });

// ── Webhooks ────────────────────────────────────────────────────────────────────────────────────

export const WEBHOOK_EVENTS = [
  'document.accepted',
  'document.rejected',
  'document.conditionally_accepted',
  'document.received',
  'organization.certified',
  'certificate.uploaded',
  'certificate.expiring',
  'certification.progressed',
  'certification.needs_action',
  'contingency.entered',
  'contingency.regularized',
  'sequence.low',
  'sequence.expiring',
] as const;
/**
 * Sent only to the company behind BillingSoft, and so in no published documentation: a payment of
 * one of BillingSoft's customers was recorded or reversed, or got its e-CF (`GET /v1/own/payments`).
 */
export const OWN_WEBHOOK_EVENTS = ['own.payment_changed'] as const;
export const webhookEventTypeSchema = z.enum(WEBHOOK_EVENTS);
export type WebhookEventType =
  (typeof WEBHOOK_EVENTS)[number] | (typeof OWN_WEBHOOK_EVENTS)[number];

/** The body of every delivery. Retried deliveries repeat the same `id`: deduplicate on it. */
export const webhookEventSchema = z.object({
  id: z.string(),
  type: webhookEventTypeSchema,
  /** The Organization the event is about: a partner receiving its customers' events tells them apart. */
  organizationId: z.string(),
  createdAt: z.iso.datetime(),
  data: z.record(z.string(), z.unknown()),
});
export type WebhookEvent = z.infer<typeof webhookEventSchema>;

/** Headers of a delivery. The signature is `t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">`. */
export const WEBHOOK_SIGNATURE_HEADER = 'BillingSoft-Signature';
export const WEBHOOK_EVENT_ID_HEADER = 'BillingSoft-Event-Id';
export const WEBHOOK_EVENT_TYPE_HEADER = 'BillingSoft-Event-Type';

export const setWebhookRequestSchema = z.object({
  url: z.url({ protocol: /^https$/, error: 'La URL debe ser https.' }).max(500),
});
export type SetWebhookRequest = z.input<typeof setWebhookRequestSchema>;

export const webhookSchema = z.object({ url: z.string(), createdAt: z.iso.datetime() });
export const DELIVERY_STATUSES_WEBHOOK = ['pending', 'delivered', 'failed'] as const;
export const webhookDeliverySchema = z.object({
  id: z.string(),
  eventId: z.string(),
  type: z.string(),
  status: z.enum(DELIVERY_STATUSES_WEBHOOK),
  attempts: z.number(),
  lastStatus: z.number().optional(),
  lastError: z.string().optional(),
  nextAttemptAt: z.iso.datetime().optional(),
  createdAt: z.iso.datetime(),
});
export type WebhookDelivery = z.infer<typeof webhookDeliverySchema>;

/** `GET /api/webhook`. */
export const webhookResponseSchema = z.object({
  webhook: webhookSchema.nullable(),
  deliveries: z.array(webhookDeliverySchema),
});
export type WebhookResponse = z.infer<typeof webhookResponseSchema>;

/** `PUT /api/webhook` and `POST /api/webhook/rotate-secret`. */
export const webhookSecretResponseSchema = z.object({
  webhook: webhookSchema,
  /** Present only when the secret was just created or rotated: it is shown once. */
  secret: z.string().optional(),
});
export type WebhookSecretResponse = z.infer<typeof webhookSecretResponseSchema>;
