import { z } from 'zod';
import { adjustmentSchema } from './documents';
import { ecfEmailSchema, ecfTextSchema, LINE_TAXES } from './ecf';
import { blankToAbsent } from './forms';

/**
 * Contracts of the Organization's own business details, `/api/organization` (implementation plan
 * 8.2): what DGII requires or prints of the issuer in every e-CF, and the default tax of a new
 * line. The RNC is the taxpayer and never changes; the plan and environment are BillingSoft's to
 * set (platform console).
 */

/** At most this many named fees an Organization keeps. */
export const MAX_FEES = 20;

/**
 * What the dashboard's invoice form starts from, and nothing the API ever assumes (a request that
 * leaves them out means off): whether prices include ITBIS, whether the legal tip is charged, and
 * the Organization's named discounts and surcharges, to add to a document in one click. A fee is a
 * global discount or surcharge as a document states it; its `description` is its name.
 */
const documentDefaultsFields = {
  pricesIncludeTax: z.boolean().default(false),
  legalTip: z.boolean().default(false),
  fees: z
    .array(adjustmentSchema)
    .max(MAX_FEES, `Puede guardar como máximo ${MAX_FEES} cargos y descuentos.`)
    .default([]),
};

/** `PUT /api/organization` — replaces the details whole: a field left blank is removed. */
export const updateOrganizationSettingsRequestSchema = z.object({
  /** `RazonSocialEmisor`, at most 150. */
  razonSocial: ecfTextSchema(150, 'Ingrese la razón social.'),
  /** `NombreComercial`. */
  tradeName: blankToAbsent(ecfTextSchema(150, 'Ingrese el nombre comercial.')),
  /** `DireccionEmisor`: DGII requires it of every issuer. */
  address: ecfTextSchema(100, 'Ingrese la dirección.'),
  /** `CorreoEmisor`. */
  email: blankToAbsent(ecfEmailSchema),
  /** The tax a new line starts with, where its document type admits it. */
  defaultTax: z.enum(LINE_TAXES),
  ...documentDefaultsFields,
});
export type UpdateOrganizationSettingsRequest = z.input<
  typeof updateOrganizationSettingsRequestSchema
>;

export const organizationSettingsSchema = z.object({
  rnc: z.string(),
  razonSocial: z.string(),
  tradeName: z.string().optional(),
  /** Absent on Organizations provisioned before it was asked for; they cannot issue until set. */
  address: z.string().optional(),
  email: z.string().optional(),
  defaultTax: z.enum(LINE_TAXES),
  ...documentDefaultsFields,
});
export type OrganizationSettings = z.infer<typeof organizationSettingsSchema>;

/** `GET`/`PUT /api/organization`. */
export const organizationSettingsResponseSchema = z.object({
  organization: organizationSettingsSchema,
});
export type OrganizationSettingsResponse = z.infer<typeof organizationSettingsResponseSchema>;
