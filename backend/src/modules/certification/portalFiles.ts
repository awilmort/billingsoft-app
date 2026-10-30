import type { SignedFileResponse } from '@billingsoft/shared';
import { AppError } from '../../lib/errors';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import type { CertificateCustody } from '../certificates/certificateCustody';
import { signXml } from '../dgii/xmlSignature';
import { Organization } from '../organizations/organization.model';

/** The files DGII's certification portal generates for the Organization to sign. */
export type PortalFileKind = 'application' | 'declaration';

/**
 * Signs a file DGII's portal generated (the application, the sworn declaration) with the current
 * Organization's certificate, if it is the Organization's own and not signed yet. Refusals are
 * `AppError`s (400); a failure to sign is the custody's or the signer's own error.
 */
export function createPortalFileSigning({
  custody,
}: {
  custody: Pick<CertificateCustody, 'sign'>;
}) {
  return async function signPortalFile(
    kind: PortalFileKind,
    xml: string,
    actor: string,
  ): Promise<SignedFileResponse> {
    const organization = await Organization.findById(
      currentOrganizationId('Signing a portal file'),
    );
    if (!organization) throw new Error('Organization not found');
    if (/<Signature[\s>]/.test(xml)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'El archivo ya está firmado.');
    }
    const statesRnc =
      kind === 'application'
        ? xml.includes(`<RNCContribuyente>${organization.rnc}</RNCContribuyente>`)
        : new RegExp(`>\\s*${organization.rnc}\\s*<`).test(xml);
    if (!statesRnc) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `El archivo no es de la organización (RNC ${organization.rnc}): descárguelo del portal de la DGII con su usuario.`,
      );
    }
    const documentRef = kind === 'application' ? 'postulacion' : 'declaracion-jurada';
    const signed = await signXml(xml, (digest) =>
      custody.sign({ organizationId: organization._id, digest, documentRef, actor }),
    );
    return { fileName: `${documentRef}-firmada.xml`, xml: signed };
  };
}

export type SignPortalFile = ReturnType<typeof createPortalFileSigning>;
