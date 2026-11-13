import { z } from 'zod';
import { emailSchema } from './auth';
import { dgiiEnvironmentSchema, type DgiiEnvironment } from './dgii';
import {
  billingIntervalSchema,
  CURRENCY,
  offeredPlanIdSchema,
  planChargeSchema,
  planIdSchema,
} from './plans';
import { addressSchema, razonSocialSchema, rncSchema } from './platform';

/**
 * Contracts of partner provisioning, `/v1/partner/*` (BILLINGSOFT_ARCHITECTURE.md §6.4). A partner
 * is an Organization of its own — with all the features of any other — that also provisions
 * Organizations for its customers (Pilloto, for each of its tenants) and acts for them through the
 * API. The customer completes the DGII certification and manages its digital certificate in
 * BillingSoft itself; the partner follows the progress.
 */

/** Names the customer Organization a partner's key acts for; see `tenantFromApiKey`. */
export const ORGANIZATION_HEADER = 'BillingSoft-Organization';

/**
 * Where a customer stands with DGII's emisor-electrónico certification, from its environment: it
 * issues documents fiscally only once `certified`.
 */
export const CERTIFICATION_STATUSES = ['not_started', 'in_progress', 'certified'] as const;
export const certificationStatusSchema = z.enum(CERTIFICATION_STATUSES);
export type CertificationStatus = z.infer<typeof certificationStatusSchema>;

const STATUS_OF_ENVIRONMENT: Record<DgiiEnvironment, CertificationStatus> = {
  testecf: 'not_started',
  certecf: 'in_progress',
  ecf: 'certified',
};
export const certificationStatusOf = (environment: DgiiEnvironment): CertificationStatus =>
  STATUS_OF_ENVIRONMENT[environment];

/** The partner's own identifier for the customer (the Pilloto tenant's id). */
const externalRefSchema = z
  .string()
  .trim()
  .min(1, 'Indique el identificador del cliente.')
  .max(100, 'El identificador no puede pasar de 100 caracteres.');

/** A customer Organization as its partner sees it. */
export const partnerOrganizationSchema = z.object({
  /** Send it as the `BillingSoft-Organization` header to act for this Organization. */
  id: z.string(),
  externalRef: z.string(),
  rnc: z.string(),
  razonSocial: z.string(),
  address: z.string().optional(),
  /**
   * The plan that sets its limits (`GET /v1/plans`); the customer pays the partner for it. An
   * operator may have put it on `custom`, which a partner cannot choose.
   */
  plan: planIdSchema,
  environment: dgiiEnvironmentSchema,
  certification: certificationStatusSchema,
  isActive: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type PartnerOrganization = z.infer<typeof partnerOrganizationSchema>;

/**
 * `POST /v1/partner/organizations`: provisions the customer's Organization with its default roles
 * and its first administrator, who is emailed a link to choose a password and then signs in to
 * BillingSoft to upload the digital certificate and complete the certification. An existing user
 * simply gains the membership.
 */
export const createPartnerOrganizationRequestSchema = z.object({
  externalRef: externalRefSchema,
  rnc: rncSchema,
  razonSocial: razonSocialSchema,
  address: addressSchema,
  plan: offeredPlanIdSchema,
  admin: z.object({
    name: z.string().trim().min(1, 'Ingrese el nombre.').max(120),
    email: emailSchema,
  }),
});
export type CreatePartnerOrganizationRequest = z.input<
  typeof createPartnerOrganizationRequestSchema
>;

/** 201. `invited`: a new user was created and emailed a link to choose their password. */
export const createPartnerOrganizationResponseSchema = z.object({
  organization: partnerOrganizationSchema,
  admin: z.object({ email: z.string(), invited: z.boolean() }),
});
export type CreatePartnerOrganizationResponse = z.infer<
  typeof createPartnerOrganizationResponseSchema
>;

/**
 * `PATCH /v1/partner/organizations/:id`. The RNC never changes (it is the taxpayer), nor does the
 * environment (DGII grants it). Deactivating (`isActive: false`) is how a customer is removed:
 * retention obligations forbid deleting.
 */
export const updatePartnerOrganizationRequestSchema = z
  .object({
    razonSocial: razonSocialSchema,
    address: addressSchema,
    plan: offeredPlanIdSchema,
    isActive: z.boolean(),
  })
  .partial()
  .strict()
  .refine((update) => Object.keys(update).length > 0, 'Indique al menos un cambio.');
export type UpdatePartnerOrganizationRequest = z.infer<
  typeof updatePartnerOrganizationRequestSchema
>;

export const partnerOrganizationResponseSchema = z.object({
  organization: partnerOrganizationSchema,
});
export type PartnerOrganizationResponse = z.infer<typeof partnerOrganizationResponseSchema>;

/** `GET /v1/partner/organizations?page=&externalRef=` — newest first. */
export const partnerOrganizationListResponseSchema = z.object({
  organizations: z.array(partnerOrganizationSchema),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
});
export type PartnerOrganizationListResponse = z.infer<typeof partnerOrganizationListResponseSchema>;

/**
 * One plan's part of a partner's statement: what BillingSoft charges the partner for it, and the
 * transactions of the month that decide the extra ones.
 */
const statementLineSchema = z.object({
  plan: planIdSchema,
  billingInterval: billingIntervalSchema,
  /** What one billing period of the plan costs the partner; `null` on a custom plan (quoted). */
  charge: planChargeSchema.nullable(),
  transactions: z.object({
    used: z.number(),
    /** `null` on a custom plan, which has no limit BillingSoft enforces. */
    included: z.number().nullable(),
    /** Beyond those included. */
    extra: z.number(),
  }),
  /** What the extra transactions of the month cost; `null` on a custom plan. */
  overageAmount: z.number().nullable(),
});

/**
 * What a partner owes BillingSoft (BILLINGSOFT_ARCHITECTURE.md §4.5): its own plan's platform fee
 * and every active customer's plan at the partner's price, with the extra transactions of the
 * Dominican calendar month so far. Nothing invoices it yet: it is the figure the partner is billed.
 */
export const partnerStatementSchema = z.object({
  currency: z.literal(CURRENCY),
  period: z.object({ start: z.iso.datetime(), end: z.iso.datetime() }),
  /** The partner's own plan: the platform fee, and the transactions it issues itself. */
  platform: statementLineSchema,
  /** The partner's active customers, oldest first. */
  customers: z.array(
    statementLineSchema.extend({
      id: z.string(),
      externalRef: z.string(),
      razonSocial: z.string(),
    }),
  ),
  totals: z.object({
    /** Due each month: every plan paid monthly, and every extra transaction of this month. */
    monthly: z.number(),
    /** Plans paid a year up front, a whole year's charge each: due when its year starts. */
    annual: z.number(),
  }),
});
export type PartnerStatement = z.infer<typeof partnerStatementSchema>;

/** `GET /v1/partner/statement` and `GET /api/partner/statement`. */
export const partnerStatementResponseSchema = z.object({ statement: partnerStatementSchema });
export type PartnerStatementResponse = z.infer<typeof partnerStatementResponseSchema>;
