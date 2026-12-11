import { z } from 'zod';
import { certificationProcessSchema } from './certification';
import type { Permission } from './permissions';

/**
 * Contracts of an Organization's onboarding (implementation plans 10.2, 10.3): the steps between
 * being provisioned and issuing e-CF in production, each derived from the Organization's own
 * records, so the checklist can never disagree with them.
 *
 * - `profile`: its address, which DGII requires on every document.
 * - `certificate`: a signing certificate (the .p12 file) that is valid now. It says nothing about
 *   DGII's certification of the Organization as an issuer, which the console's board shows beside
 *   the steps (`PlatformOnboarding.certification`) and which production, the last two steps,
 *   already requires.
 * - `sequences`: a production e-NCF range DGII authorized, that documents can still be numbered from.
 * - `first_document`: a production document of its own that DGII accepted.
 */
export const ONBOARDING_STEPS = ['profile', 'certificate', 'sequences', 'first_document'] as const;
export const onboardingStepSchema = z.enum(ONBOARDING_STEPS);
export type OnboardingStep = z.infer<typeof onboardingStepSchema>;

/** The steps that are about issuing in production, and so wait for the Organization to be there. */
export const PRODUCTION_ONBOARDING_STEPS = [
  'sequences',
  'first_document',
] as const satisfies readonly OnboardingStep[];

/**
 * What a member needs to do each step. The checklist is the Organization's; what each member sees
 * of it is their own part, so a member is never sent to a page their role cannot open (a partner's
 * customer certifies and nothing else).
 *
 * Registering the reception and approval URLs with DGII is not a step here: it is part of the
 * certification, which the certification wizard walks through (`DGII_PEER_URLS`).
 */
export const ONBOARDING_STEP_PERMISSIONS = {
  profile: 'billing.settings.manage',
  certificate: 'billing.certificates.manage',
  sequences: 'billing.sequences.manage',
  first_document: 'billing.invoices.manage',
} as const satisfies Record<OnboardingStep, Permission>;

/** The `steps` a member holding `permissions` can act on. */
export const onboardingStepsFor = <T extends { step: OnboardingStep }>(
  steps: readonly T[],
  permissions: readonly Permission[],
): T[] => steps.filter(({ step }) => permissions.includes(ONBOARDING_STEP_PERMISSIONS[step]));

export const onboardingChecklistSchema = z.object({
  steps: z.array(z.object({ step: onboardingStepSchema, done: z.boolean() })),
  complete: z.boolean(),
  /**
   * Whether the Organization is in DGII's production environment. `sequences` and `first_document`
   * are about issuing there, so they cannot be done before: its ranges and documents in the test
   * and certification environments do not count.
   */
  inProduction: z.boolean(),
});
export type OnboardingChecklist = z.infer<typeof onboardingChecklistSchema>;

/**
 * The URLs every Organization registers with DGII during its certification (one set for all: peers
 * are routed by the RNC in each document). The authentication service is optional and not offered (BILLINGSOFT_ARCHITECTURE.md
 * §3.4).
 */
export const DGII_PEER_URLS = {
  reception: 'https://api.billingsoft.net/fe/recepcion/api/ecf',
  approval: 'https://api.billingsoft.net/fe/aprobacioncomercial/api/ecf',
} as const;

/** `GET /api/onboarding` — the active Organization's checklist. */
export const onboardingResponseSchema = onboardingChecklistSchema;
export type OnboardingResponse = OnboardingChecklist;

/** One Organization on the platform console's onboarding board. */
export const platformOnboardingSchema = onboardingChecklistSchema.extend({
  /** Where DGII's certification of the Organization as an issuer stands, as the API reports it. */
  certification: certificationProcessSchema,
  organizationId: z.string(),
  razonSocial: z.string(),
  rnc: z.string(),
  createdAt: z.iso.datetime(),
});
export type PlatformOnboarding = z.infer<typeof platformOnboardingSchema>;

/** `GET /api/platform/onboarding` — active Organizations, the furthest from done first. */
export const platformOnboardingListResponseSchema = z.object({
  organizations: z.array(platformOnboardingSchema),
});
export type PlatformOnboardingListResponse = z.infer<typeof platformOnboardingListResponseSchema>;
