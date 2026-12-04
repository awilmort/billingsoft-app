import { z } from 'zod';
import { emailSchema } from './auth';
import { accountLockSchema } from './billing';
import { dgiiEnvironmentSchema } from './dgii';
import { ecfTextSchema } from './ecf';
import {
  billingIntervalSchema,
  customTransactionsSchema,
  planDiscountSchema,
  planIdSchema,
} from './plans';

/**
 * Contracts of the platform console's API, `/api/platform/*` (BILLINGSOFT_ARCHITECTURE.md §5.4):
 * BillingSoft's own operators, never an Organization's users.
 */

/** `GET /api/platform/me` — the signed-in operator. */
export const platformMeResponseSchema = z.object({
  operator: z.object({
    id: z.string(),
    email: z.string(),
    name: z.string(),
    totpEnabled: z.boolean(),
  }),
});
export type PlatformMeResponse = z.infer<typeof platformMeResponseSchema>;

/** 9 digits for a company's RNC, 11 for a person's cédula. */
export const rncSchema = z
  .string()
  .trim()
  .regex(/^(\d{9}|\d{11})$/, 'El RNC debe tener 9 dígitos (u 11 si es una cédula).');

/**
 * Where an Organization stands in onboarding (certificate, sequences, first document). Only
 * a status for now; Phase 10 turns it into the full checklist.
 */
export const ONBOARDING_STATUSES = ['pending', 'complete'] as const;
export const onboardingStatusSchema = z.enum(ONBOARDING_STATUSES);
export type OnboardingStatus = z.infer<typeof onboardingStatusSchema>;

/** As the RNC registry has it, and as DGII takes it (`RazonSocialEmisor`, at most 150). */
export const razonSocialSchema = ecfTextSchema(150, 'Ingrese la razón social.');

/**
 * Where the Organization is, as its e-CFs state it (`DireccionEmisor`): DGII requires it of every
 * issuer.
 */
export const addressSchema = ecfTextSchema(100, 'Ingrese la dirección.');

/** An Organization as the platform console sees it. */
export const platformOrganizationSchema = z.object({
  id: z.string(),
  razonSocial: z.string(),
  rnc: z.string(),
  plan: planIdSchema,
  billingInterval: billingIntervalSchema,
  /** While it tries BillingSoft without paying: when that ends. Absent once subscribed. */
  trialEndsAt: z.iso.datetime().optional(),
  /** The discount on its plan's price an operator granted; absent when it has none. */
  discount: planDiscountSchema.optional(),
  /** What a custom plan was agreed for: its monthly transactions and price, and from when. */
  contract: z
    .object({
      transactions: z.number().int(),
      monthlyPrice: z.number(),
      startedAt: z.iso.datetime(),
    })
    .optional(),
  /** Why it cannot issue, if it is locked: an unconfirmed transfer, or an operator's decision. */
  lock: accountLockSchema.optional(),
  /** The custom plan it asked for, until an operator answers. */
  customPlanRequest: z
    .object({ transactions: z.number().int(), requestedAt: z.iso.datetime() })
    .optional(),
  /** Absent on Organizations provisioned before it was asked for; they cannot issue until set. */
  address: z.string().optional(),
  ambiente: dgiiEnvironmentSchema,
  onboardingStatus: onboardingStatusSchema,
  isActive: z.boolean(),
  /** The email of its owner (whoever signed it up). */
  ownerEmail: z.string().optional(),
  /** Where BillingSoft writes to it: its billing email, its own, or its owner's. */
  contactEmail: z.string().optional(),
  /**
   * The partner that provisioned it, and the partner's own identifier for it. An Organization is
   * itself a partner when its plan is `partner` (BILLINGSOFT_ARCHITECTURE.md §6.4).
   */
  partnerId: z.string().optional(),
  externalRef: z.string().optional(),
  createdAt: z.iso.datetime(),
});
export type PlatformOrganization = z.infer<typeof platformOrganizationSchema>;

/** `GET /api/platform/organizations` — newest first. */
export const platformOrganizationListResponseSchema = z.object({
  organizations: z.array(platformOrganizationSchema),
});
export type PlatformOrganizationListResponse = z.infer<
  typeof platformOrganizationListResponseSchema
>;

/** `GET`/`PATCH /api/platform/organizations/:id`. */
export const platformOrganizationResponseSchema = z.object({
  organization: platformOrganizationSchema,
});
export type PlatformOrganizationResponse = z.infer<typeof platformOrganizationResponseSchema>;

/**
 * `POST /api/platform/organizations` — provisions an Organization in one call: the Organization,
 * its default roles, and its first admin (a new user is emailed a link to choose a password; an
 * existing one simply gains the membership).
 */
export const createOrganizationRequestSchema = z
  .object({
    razonSocial: razonSocialSchema,
    rnc: rncSchema,
    plan: planIdSchema,
    billingInterval: billingIntervalSchema.default('monthly'),
    address: addressSchema,
    ambiente: dgiiEnvironmentSchema.default('testecf'),
    admin: z.object({
      name: z.string().trim().min(1, 'Ingrese el nombre.').max(120),
      email: emailSchema,
    }),
  })
  .refine(({ plan, billingInterval }) => !(plan === 'partner' && billingInterval !== 'monthly'), {
    path: ['billingInterval'],
    message: 'Un socio solo puede pagar mensualmente.',
  });
export type CreateOrganizationRequest = z.input<typeof createOrganizationRequestSchema>;

/** 201. `invited`: a new user was created and emailed a link to choose their password. */
export const createOrganizationResponseSchema = z.object({
  organization: platformOrganizationSchema,
  admin: z.object({ email: z.string(), invited: z.boolean() }),
});
export type CreateOrganizationResponse = z.infer<typeof createOrganizationResponseSchema>;

/**
 * `PATCH /api/platform/organizations/:id`. The RNC is the taxpayer, so it changes only for an
 * Organization that has never been in production, and doing so resets its certificate and
 * certification and returns it to `testecf` (rncChange.ts): `ambiente` cannot be sent with it. There
 * is no DELETE — retention obligations forbid it (§3.8) — so deactivating is `isActive: false`.
 */
export const updateOrganizationRequestSchema = z
  .object({
    razonSocial: razonSocialSchema,
    rnc: rncSchema,
    plan: planIdSchema,
    billingInterval: billingIntervalSchema,
    /** `null` ends the trial: the Organization has subscribed. */
    trialEndsAt: z.iso.datetime().nullable(),
    /** Grants a discount on the plan's price, replacing any; `null` takes it away. */
    discount: planDiscountSchema.nullable(),
    address: addressSchema,
    ambiente: dgiiEnvironmentSchema,
    isActive: z.boolean(),
    /**
     * Puts it on a custom plan of `transactions` a month (or resizes the one it is on), from now.
     * `monthlyPrice` is what it costs; left out, the price list's for that many. It answers a
     * request for one, if the Organization made it.
     */
    customContract: z
      .object({
        transactions: customTransactionsSchema,
        monthlyPrice: z
          .number()
          .min(0)
          .refine(
            (price) => Math.round(price * 100) / 100 === price,
            'Use a lo sumo dos decimales.',
          )
          .optional(),
      })
      .strict(),
    /** `null` declines the custom plan the Organization asked for. */
    customPlanRequest: z.null(),
  })
  .partial()
  .strict()
  .refine((update) => Object.keys(update).length > 0, 'Indique al menos un cambio.')
  .refine(
    (update) => !(update.rnc && update.ambiente),
    'Cambiar el RNC devuelve la organización al ambiente de pruebas (testecf): no envíe también el ambiente.',
  )
  .refine(
    (update) => !(update.customContract && update.plan),
    'Un contrato personalizado ya pone la organización en el plan personalizado: no envíe también el plan.',
  );
export type UpdateOrganizationRequest = z.infer<typeof updateOrganizationRequestSchema>;
