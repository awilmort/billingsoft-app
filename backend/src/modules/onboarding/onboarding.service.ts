import {
  ONBOARDING_STEPS,
  type DgiiEnvironment,
  type OnboardingChecklist,
  type PlatformOnboarding,
} from '@billingsoft/shared';
import type { Types } from 'mongoose';
import type { Logger } from '../../lib/logger';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { Certificate } from '../certificates/certificate.model';
import { certificateState } from '../certificates/certificateState';
import type { Directory } from '../directory/directory.service';
import { DirectoryEntry } from '../directory/directoryEntry.model';
import { EcfDocument } from '../documents/ecfDocument.model';
import { Organization } from '../organizations/organization.model';
import type { Sequences } from '../sequences/sequences.service';

export interface OnboardingDependencies {
  sequences: Pick<Sequences, 'list'>;
  directory: Pick<Directory, 'lookup'>;
  logger: Logger;
  now: () => Date;
}

/**
 * The onboarding checklist of Organizations (implementation plans 10.2, 10.3), derived from their
 * own records. An Organization whose steps are all done is marked `complete`, and stays so: a
 * certificate expiring later is a matter for its own warnings, not a return to onboarding.
 */
export function createOnboarding({ sequences, directory, logger, now }: OnboardingDependencies) {
  /**
   * Whether DGII's directory in `environment` lists the issuer `rnc`: the cache, then (if `live`)
   * DGII itself.
   */
  async function isInDirectory(
    rnc: string,
    environment: DgiiEnvironment,
    live: boolean,
  ): Promise<boolean> {
    if (await DirectoryEntry.exists({ environment, rnc })) return true;
    if (!live) return false;
    try {
      return !!(await directory.lookup(rnc));
    } catch {
      // No certificate to ask DGII with, or DGII unreachable: not confirmed.
      return false;
    }
  }

  /** The checklist of the Organization `organizationId`, inside its tenant context. */
  async function checklistIn(organizationId: Types.ObjectId, live: boolean) {
    const organization = await Organization.findById(organizationId);
    if (!organization) throw new Error(`Organization ${String(organizationId)} not found`);
    const [certificate, ranges, directoryListed, accepted] = await Promise.all([
      Certificate.findOne({ status: 'active' }),
      sequences.list(),
      isInDirectory(organization.rnc, organization.ambiente, live),
      EcfDocument.exists({ status: { $in: ['accepted', 'conditionally_accepted'] } }),
    ]);
    const done: Record<(typeof ONBOARDING_STEPS)[number], boolean> = {
      profile: !!organization.address,
      certificate:
        !!certificate && ['valid', 'expiring'].includes(certificateState(certificate, now())),
      sequences: ranges.some((range) => range.usable),
      directory: directoryListed,
      first_document: !!accepted,
    };
    const checklist: OnboardingChecklist = {
      steps: ONBOARDING_STEPS.map((step) => ({ step, done: done[step] })),
      complete: ONBOARDING_STEPS.every((step) => done[step]),
    };
    if (checklist.complete && organization.onboardingStatus !== 'complete') {
      await Organization.updateOne({ _id: organizationId }, { onboardingStatus: 'complete' });
      logger.info({ organizationId: String(organizationId) }, 'Organization onboarding complete');
    }
    return checklist;
  }

  return {
    /** The current tenant's checklist; the directory is confirmed with DGII when not cached. */
    checklist: (organizationId: Types.ObjectId) => checklistIn(organizationId, true),

    /**
     * Every active Organization's checklist, the furthest from done first, for the platform
     * console. Reads the directory from the cache only: confirming each with DGII is the
     * Organization's own check.
     */
    async board(operatorId: Types.ObjectId): Promise<PlatformOnboarding[]> {
      const organizations = await runAsPlatform(
        { reason: 'list onboarding', actor: `platform:${String(operatorId)}`, logger },
        () => Organization.find({ isActive: true }),
      );
      const board = await Promise.all(
        organizations.map(async (organization) => ({
          organizationId: String(organization._id),
          razonSocial: organization.razonSocial,
          rnc: organization.rnc,
          createdAt: organization.createdAt.toISOString(),
          ...(await runWithTenant(organization._id, () => checklistIn(organization._id, false))),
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
