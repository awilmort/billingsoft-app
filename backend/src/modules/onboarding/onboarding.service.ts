import {
  ONBOARDING_STEPS,
  type OnboardingChecklist,
  type PlatformOnboarding,
} from '@billingsoft/shared';
import type { Types } from 'mongoose';
import type { Logger } from '../../lib/logger';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { Certificate } from '../certificates/certificate.model';
import { certificateState } from '../certificates/certificateState';
import type { CertificationFactsReader } from '../certification/certificationFacts';
import { EcfDocument } from '../documents/ecfDocument.model';
import { Organization } from '../organizations/organization.model';
import type { Sequences } from '../sequences/sequences.service';

export interface OnboardingDependencies {
  sequences: Pick<Sequences, 'list'>;
  /** Where each Organization's DGII certification stands, for the platform console's board. */
  certificationFacts: Pick<CertificationFactsReader, 'ofOrganizations'>;
  logger: Logger;
  now: () => Date;
}

/**
 * The onboarding checklist of Organizations (implementation plans 10.2, 10.3), derived from their
 * own records. An Organization whose steps are all done is marked `complete`, and stays so: a
 * certificate expiring later is a matter for its own warnings, not a return to onboarding.
 *
 * The checklist ends at issuing e-CF in production, so the ranges and the document it counts are
 * the production ones (`ecf`): what an Organization has in DGII's test and certification
 * environments (the ranges and documents of its own certification) says nothing about being ready
 * to issue for real, and the Organization is not complete until DGII has certified it.
 */
export function createOnboarding({
  sequences,
  certificationFacts,
  logger,
  now,
}: OnboardingDependencies) {
  /** The checklist of the Organization `organizationId`, inside its tenant context. */
  async function checklistIn(organizationId: Types.ObjectId) {
    const organization = await Organization.findById(organizationId);
    if (!organization) throw new Error(`Organization ${String(organizationId)} not found`);
    const inProduction = organization.ambiente === 'ecf';
    const [certificate, ranges, accepted] = await Promise.all([
      Certificate.findOne({ status: 'active' }),
      // The ranges listed are those of the Organization's environment: production ones only when
      // it is there.
      inProduction ? sequences.list() : [],
      inProduction
        ? EcfDocument.exists({
            environment: 'ecf',
            status: { $in: ['accepted', 'conditionally_accepted'] },
          })
        : null,
    ]);
    const done: Record<(typeof ONBOARDING_STEPS)[number], boolean> = {
      profile: !!organization.address,
      certificate:
        !!certificate && ['valid', 'expiring'].includes(certificateState(certificate, now())),
      sequences: ranges.some((range) => range.usable),
      first_document: !!accepted,
    };
    const checklist: OnboardingChecklist = {
      steps: ONBOARDING_STEPS.map((step) => ({ step, done: done[step] })),
      complete: ONBOARDING_STEPS.every((step) => done[step]),
      inProduction,
    };
    if (checklist.complete && organization.onboardingStatus !== 'complete') {
      await Organization.updateOne({ _id: organizationId }, { onboardingStatus: 'complete' });
      logger.info({ organizationId: String(organizationId) }, 'Organization onboarding complete');
    }
    // One marked complete before the checklist counted production only, still certifying: it was
    // never ready to issue for real.
    if (!inProduction && organization.onboardingStatus === 'complete') {
      await Organization.updateOne({ _id: organizationId }, { onboardingStatus: 'pending' });
      logger.info(
        { organizationId: String(organizationId) },
        'Organization onboarding is pending again: it is not in production',
      );
    }
    return checklist;
  }

  return {
    /** The current tenant's checklist. */
    checklist: (organizationId: Types.ObjectId) => checklistIn(organizationId),

    /**
     * Every active Organization's checklist and DGII certification, the furthest from done first,
     * for the platform console.
     */
    async board(operatorId: Types.ObjectId): Promise<PlatformOnboarding[]> {
      const actor = `platform:${String(operatorId)}`;
      const organizations = await runAsPlatform({ reason: 'list onboarding', actor, logger }, () =>
        Organization.find({ isActive: true }),
      );
      const certifications = await certificationFacts.ofOrganizations(organizations, actor);
      const board = await Promise.all(
        organizations.map(async (organization) => ({
          organizationId: String(organization._id),
          razonSocial: organization.razonSocial,
          rnc: organization.rnc,
          createdAt: organization.createdAt.toISOString(),
          certification: certifications.get(String(organization._id))!.process,
          ...(await runWithTenant(organization._id, () => checklistIn(organization._id))),
        })),
      );
      const doneCount = (entry: PlatformOnboarding) => entry.steps.filter((s) => s.done).length;
      return board.sort(
        (a, b) => doneCount(a) - doneCount(b) || a.createdAt.localeCompare(b.createdAt),
      );
    },
  };
}

export type Onboarding = ReturnType<typeof createOnboarding>;
