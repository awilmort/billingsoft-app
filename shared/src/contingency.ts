import { z } from 'zod';
import { ecfTextSchema } from './ecf';

/**
 * Contracts of contingency mode, `/api/contingencies` (implementation plan 9.1;
 * BILLINGSOFT_ARCHITECTURE.md §3.7, Decreto 587-24).
 *
 * `offline_signing`: DGII could not be reached, but e-CFs can still be generated: they are signed
 * and kept, marked as issued in contingency, and sent within 72 hours of DGII being reachable
 * again. `notified`: e-CFs cannot be generated at all; the Organization notified DGII and issues
 * authorized paper documents for at most 15 calendar days, then regularizes them within 30 days of
 * the contingency ending. Only a duly notified period counts, so DGII's notification is recorded
 * by the Organization, which makes it outside BillingSoft.
 */
export const CONTINGENCY_KINDS = ['offline_signing', 'notified'] as const;
export const contingencyKindSchema = z.enum(CONTINGENCY_KINDS);
export type ContingencyKind = z.infer<typeof contingencyKindSchema>;

/** `active` (ongoing), `ended` (over, with documents still to send or to regularize), `closed`. */
export const CONTINGENCY_STATUSES = ['active', 'ended', 'closed'] as const;
export const contingencyStatusSchema = z.enum(CONTINGENCY_STATUSES);
export type ContingencyStatus = z.infer<typeof contingencyStatusSchema>;

/** How long a notified contingency may last, in calendar days. */
export const NOTIFIED_MAX_DAYS = 15;
/** How long after a notified contingency ends it must be regularized, in calendar days. */
export const REGULARIZATION_DAYS = 30;
/** How long after DGII is reachable again contingency e-CFs must be sent, in hours. */
export const TRANSMISSION_HOURS = 72;

/** The legend a printed e-CF issued in contingency must carry. */
export const CONTINGENCY_LEGEND = 'e-CF emitido en modalidad de contingencia';

/** The clock a contingency is running against, and whether it has run out. */
export const CONTINGENCY_DEADLINE_KINDS = ['end', 'transmit', 'regularize'] as const;
export const contingencyDeadlineSchema = z.object({
  kind: z.enum(CONTINGENCY_DEADLINE_KINDS),
  /** The last instant to comply. */
  at: z.iso.datetime(),
  overdue: z.boolean(),
});
export type ContingencyDeadline = z.infer<typeof contingencyDeadlineSchema>;

export const contingencySchema = z.object({
  id: z.string(),
  kind: contingencyKindSchema,
  status: contingencyStatusSchema,
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().optional(),
  closedAt: z.iso.datetime().optional(),
  /** Notified contingencies: why, and DGII's reference for the notification. */
  reason: z.string().optional(),
  dgiiReference: z.string().optional(),
  /** Offline signing: documents issued in it that DGII has not received yet. */
  pendingDocuments: z.number().optional(),
  /** The clock still running, if any: none once closed, nor while offline signing is ongoing. */
  deadline: contingencyDeadlineSchema.optional(),
});
export type Contingency = z.infer<typeof contingencySchema>;

/** `POST /api/contingencies` — records a contingency the Organization notified to DGII. */
export const startContingencyRequestSchema = z.object({
  /** The first day of the contingency, `YYYY-MM-DD`: today or earlier. */
  startedOn: z.iso.date('Ingrese una fecha válida.'),
  reason: ecfTextSchema(250, 'Indique el motivo.'),
  dgiiReference: ecfTextSchema(60, 'Indique la referencia de la notificación a la DGII.'),
});
export type StartContingencyRequest = z.input<typeof startContingencyRequestSchema>;

/** `GET /api/contingencies` — newest first. */
export const contingencyListResponseSchema = z.object({
  contingencies: z.array(contingencySchema),
});
export type ContingencyListResponse = z.infer<typeof contingencyListResponseSchema>;

/** `POST /api/contingencies` (201), `POST /api/contingencies/:id/end|regularize`. */
export const contingencyResponseSchema = z.object({ contingency: contingencySchema });
export type ContingencyResponse = z.infer<typeof contingencyResponseSchema>;

/** An Organization's contingency, as the platform console lists them. */
export const platformContingencySchema = contingencySchema.extend({
  organizationId: z.string(),
  razonSocial: z.string(),
  rnc: z.string(),
});
export type PlatformContingency = z.infer<typeof platformContingencySchema>;

/** `GET /api/platform/contingencies` — those not closed, then the most urgent first. */
export const platformContingencyListResponseSchema = z.object({
  contingencies: z.array(platformContingencySchema),
});
export type PlatformContingencyListResponse = z.infer<typeof platformContingencyListResponseSchema>;
