import type { ClientSession } from 'mongoose';
import { AppError } from '../../lib/errors';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { supersedeActiveCertificate } from '../certificates/certificateCustody';
import { Certification, SetDocument } from '../certification/certification.model';
import { EcfDocument } from '../documents/ecfDocument.model';
import { ReceivedDocument } from '../receiving/receivedDocument.model';
import { Sequence } from '../sequences/sequence.model';

/** What the change removed, because it belonged to the taxpayer the Organization was. */
export interface RncChangeReset {
  certificate: boolean;
  certification: boolean;
  testSetDocuments: number;
}

const PRODUCTION = 'ecf' as const;

/**
 * Whether the Organization has ever held production data under its RNC: it is in production now,
 * or it has a document, a sequence or a received document of the production environment (an
 * operator can move an Organization out of production, but what it issued there stays real).
 * Tests (`testecf`, `certecf`) never count. Runs in platform mode, so it names the Organization.
 */
export async function hasBeenInProduction(
  organization: OrganizationDocument,
  session: ClientSession,
): Promise<boolean> {
  if (organization.ambiente === PRODUCTION) return true;
  const inProduction = { organizationId: organization._id, environment: PRODUCTION };
  return Boolean(
    (await EcfDocument.exists(inProduction).session(session)) ||
    (await Sequence.exists(inProduction).session(session)) ||
    (await ReceivedDocument.exists(inProduction).session(session)),
  );
}

/**
 * Changes the RNC of an Organization that has not been in production yet, for an operator (for a
 * partner who registered with a cédula and later gets a company RNC). It is a different taxpayer
 * from then on, so everything tied to the old one is reset: the signing certificate is retired, the
 * certification and its test sets are deleted, and the Organization goes back to `testecf`. The
 * documents and sequences it made in tests stay: they are test data, not fiscal records. Applies
 * the new values to `organization` without saving it, and returns what it removed. Run it in the
 * operator's transaction, in platform mode, so a failed save undoes the reset.
 */
export async function changeRnc(
  organization: OrganizationDocument,
  rnc: string,
  at: Date,
  session: ClientSession,
): Promise<RncChangeReset> {
  if (await hasBeenInProduction(organization, session)) {
    const message =
      'No se puede cambiar el RNC: la organización ya ha estado en producción (ambiente ecf).';
    throw new AppError(409, 'CONFLICT', message, { rnc: message });
  }

  const organizationId = organization._id;
  const reset: RncChangeReset = {
    certificate: await supersedeActiveCertificate(organizationId, at, session),
    certification:
      (await Certification.deleteOne({ _id: organizationId }, { session })).deletedCount > 0,
    testSetDocuments: (await SetDocument.deleteMany({ organizationId }, { session })).deletedCount,
  };

  // The one place the RNC is written: elsewhere it is immutable (one Organization per taxpayer).
  organization.set('rnc', rnc, { overwriteImmutable: true });
  organization.set('ambiente', 'testecf');
  return reset;
}
