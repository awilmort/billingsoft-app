import type { BillingIssuer } from '@billingsoft/shared';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import type { Logger } from '../../lib/logger';
import { Certificate } from '../certificates/certificate.model';
import { certificateState } from '../certificates/certificateState';
import { Organization } from '../organizations/organization.model';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';

export interface IssuerDependencies {
  /** The company's own RNC (`DGII_DIRECTORY_RNC`); none when the API is not told it. */
  rnc?: string;
  /** Development only: issue from any DGII environment, not only production (`BILLING_ISSUER_ANY_ENVIRONMENT`). */
  anyEnvironment?: boolean;
  logger: Logger;
  now: () => Date;
}

export interface ResolvedIssuer {
  issuer: BillingIssuer;
  /** The Organization to issue from, only when it `state` is `ready`. */
  organization?: OrganizationDocument;
}

/**
 * The Organization BillingSoft issues its own e-CF from, and whether it can: it is the company's
 * own, named by `DGII_DIRECTORY_RNC` — the same taxpayer, and so the same Organization, Pilloto
 * issues from — and it must be active, in DGII's production environment, with a certificate that
 * signs. Without it payments are still recorded; their e-CF waits.
 */
export function createIssuerResolver({
  rnc,
  anyEnvironment = false,
  logger,
  now,
}: IssuerDependencies) {
  return {
    /** The RNC the issuer is looked up by, if the API was told it. */
    rnc,

    /** The id of BillingSoft's own Organization, whether or not it can issue; none if not found. */
    async organizationId(): Promise<string | null> {
      if (!rnc) return null;
      const organization = await Organization.findOne({ rnc }).select('_id');
      return organization ? String(organization._id) : null;
    },

    async resolve(): Promise<ResolvedIssuer> {
      if (!rnc) return { issuer: { state: 'not_configured', rnc: null, organization: null } };
      const organization = await runAsPlatform(
        { reason: 'find BillingSoft’s own Organization', actor: 'system:billing', logger },
        () => Organization.findOne({ rnc }),
      );
      if (!organization) return { issuer: { state: 'not_found', rnc, organization: null } };

      const ref = { id: String(organization._id), razonSocial: organization.razonSocial };
      const state = !organization.isActive
        ? 'inactive'
        : organization.ambiente !== 'ecf' && !anyEnvironment
          ? 'not_production'
          : (await hasWorkingCertificate(organization))
            ? 'ready'
            : 'no_certificate';
      return {
        issuer: { state, rnc, organization: ref },
        ...(state === 'ready' && { organization }),
      };
    },
  };

  async function hasWorkingCertificate(organization: OrganizationDocument): Promise<boolean> {
    const active = await runWithTenant(organization._id, () =>
      Certificate.findOne({ status: 'active' }),
    );
    return !!active && ['valid', 'expiring'].includes(certificateState(active, now()));
  }
}

export type IssuerResolver = ReturnType<typeof createIssuerResolver>;
