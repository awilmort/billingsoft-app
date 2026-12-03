import {
  certificationProcessOf,
  type CertificateState,
  type CertificationProcess,
  type DgiiEnvironment,
} from '@billingsoft/shared';
import type { Types } from 'mongoose';
import type { Logger } from '../../lib/logger';
import { currentOrganizationId, runAsPlatform } from '../../tenancy/tenantContext';
import { Certificate } from '../certificates/certificate.model';
import { certificateState } from '../certificates/certificateState';
import { Organization } from '../organizations/organization.model';
import { Certification, type CertificationAttributes } from './certification.model';
import { automationProgressOf } from './certificationAutomation';

/** Where an Organization's digital certificate and DGII certification stand. */
export interface CertificationFacts {
  certificate: CertificateState | 'none';
  process: CertificationProcess;
}

/** The process of an Organization from its records: what the API reports of its certification. */
export function processFrom(
  environment: DgiiEnvironment,
  certification: Pick<CertificationAttributes, 'automation'> | null,
  hasPortalPassword: boolean,
): CertificationProcess {
  return certificationProcessOf(
    environment,
    !!certification,
    automationProgressOf(certification?.automation, hasPortalPassword),
  );
}

export interface CertificationFactsDependencies {
  logger: Logger;
  now: () => Date;
}

/**
 * Reads where certifications stand, for the software that follows them through the API: the
 * current Organization's process, and — for a partner's customer list — those of many Organizations
 * at once (two reads for the whole page, not two per customer).
 */
export function createCertificationFacts({ logger, now }: CertificationFactsDependencies) {
  return {
    /** The current Organization's process, inside its tenant context. */
    async currentProcess(): Promise<CertificationProcess> {
      const organizationId = currentOrganizationId('Reading the certification process');
      const [organization, certification, withPassword] = await Promise.all([
        Organization.findById(organizationId, { ambiente: 1 }),
        Certification.findOne(),
        Certification.exists({ portalPassword: { $exists: true } }),
      ]);
      return processFrom(organization!.ambiente, certification, !!withPassword);
    },

    /**
     * Where each of `organizations` stands, by id. Reads across Organizations, which is only for the
     * partner that provisioned them: `actor` is who asked, for the platform-mode log.
     */
    async ofOrganizations(
      organizations: readonly { _id: Types.ObjectId; ambiente: DgiiEnvironment }[],
      actor: string,
    ): Promise<Map<string, CertificationFacts>> {
      const ids = organizations.map(({ _id }) => _id);
      const [certifications, certificates, withPassword] = await runAsPlatform(
        { reason: 'read the certification of a partner’s customers', actor, logger },
        () =>
          Promise.all([
            Certification.find({ organizationId: { $in: ids } }),
            Certificate.find({ organizationId: { $in: ids }, status: 'active' }),
            Certification.distinct('organizationId', {
              organizationId: { $in: ids },
              portalPassword: { $exists: true },
            }),
          ]),
      );
      const byId = <T extends { organizationId: Types.ObjectId }>(records: T[]) =>
        new Map(records.map((record) => [String(record.organizationId), record]));
      const certificationOf = byId(certifications);
      const certificateOf = byId(certificates);
      const passwordSet = new Set(withPassword.map(String));
      return new Map(
        organizations.map(({ _id, ambiente }) => {
          const id = String(_id);
          const certificate = certificateOf.get(id);
          return [
            id,
            {
              certificate: certificate ? certificateState(certificate, now()) : 'none',
              process: processFrom(ambiente, certificationOf.get(id) ?? null, passwordSet.has(id)),
            },
          ];
        }),
      );
    },
  };
}

export type CertificationFactsReader = ReturnType<typeof createCertificationFacts>;
