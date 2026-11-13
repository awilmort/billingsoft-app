import { z } from 'zod';
import type { Permission } from './permissions';

/**
 * Contracts of an Organization's onboarding (implementation plans 10.2, 10.3): the steps between
 * being provisioned and issuing e-CF in production, each derived from the Organization's own
 * records, so the checklist can never disagree with them.
 *
 * - `profile`: its address, which DGII requires on every document.
 * - `certificate`: a signing certificate that is valid now.
 * - `sequences`: an e-NCF range DGII authorized, that documents can still be numbered from.
 * - `directory`: its reception and approval URLs registered in DGII's directory (a step DGII's side
 *   takes, once the Organization asks it to).
 * - `first_document`: a document of its own that DGII accepted.
 */
export const ONBOARDING_STEPS = [
  'profile',
  'certificate',
  'sequences',
  'directory',
  'first_document',
] as const;
export const onboardingStepSchema = z.enum(ONBOARDING_STEPS);
export type OnboardingStep = z.infer<typeof onboardingStepSchema>;

/**
 * What a member needs to do each step, or `null` when any member can (it is DGII's to take). The
 * checklist is the Organization's; what each member sees of it is their own part, so a member is
 * never sent to a page their role cannot open (a partner's customer certifies and nothing else).
 */
export const ONBOARDING_STEP_PERMISSIONS = {
  profile: 'billing.settings.manage',
  certificate: 'billing.certificates.manage',
  sequences: 'billing.sequences.manage',
  directory: null,
  first_document: 'billing.invoices.manage',
} as const satisfies Record<OnboardingStep, Permission | null>;

/** The `steps` a member holding `permissions` can act on. */
export const onboardingStepsFor = <T extends { step: OnboardingStep }>(
  steps: readonly T[],
  permissions: readonly Permission[],
): T[] =>
  steps.filter(({ step }) => {
    const needed = ONBOARDING_STEP_PERMISSIONS[step];
    return needed === null || permissions.includes(needed);
  });

export const onboardingChecklistSchema = z.object({
  steps: z.array(z.object({ step: onboardingStepSchema, done: z.boolean() })),
  complete: z.boolean(),
});
export type OnboardingChecklist = z.infer<typeof onboardingChecklistSchema>;

/**
 * The URLs every Organization registers with DGII (one set for all: peers are routed by the RNC in
 * each document). The authentication service is optional and not offered (BILLINGSOFT_ARCHITECTURE.md
 * §3.4).
 */
export const DGII_PEER_URLS = {
  reception: 'https://api.billingsoft.net/fe/recepcion/api/ecf',
  approval: 'https://api.billingsoft.net/fe/aprobacioncomercial/api/ecf',
} as const;

/** `GET /api/onboarding` — the active Organization's checklist, and the URLs to register. */
export const onboardingResponseSchema = onboardingChecklistSchema.extend({
  peerUrls: z.object({ reception: z.string(), approval: z.string() }),
});
export type OnboardingResponse = z.infer<typeof onboardingResponseSchema>;

/** One Organization on the platform console's onboarding board. */
export const platformOnboardingSchema = onboardingChecklistSchema.extend({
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
