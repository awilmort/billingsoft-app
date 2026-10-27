import type { Types } from 'mongoose';
import type { CertificateCustody } from '../certificates/certificateCustody';
import { signXml } from '../dgii/xmlSignature';
import { Organization } from '../organizations/organization.model';
import { EcfInvoiceError, type EcfInvoice } from './ecfInvoice';
import { generateEcfXml, type GeneratedEcf } from './ecfXml';
import { buildRfce, ecfFacts } from './rfce';

/**
 * Signed e-CF (implementation plan 2.4): generates an invoice's XML (ecfXml.ts) and signs it with
 * the Organization's certificate through custody (xmlSignature.ts, certificateCustody.ts). What it
 * returns is the document to send DGII, exactly as is. A type 32 under DOP 250,000 is sent as its
 * signed summary instead (`signRfce`, implementation plan 3.2).
 */

/** An invoice ready to sign: everything but `signedAt`, which is the moment it is signed. */
export type UnsignedEcfInvoice = Omit<EcfInvoice, 'signedAt'>;

export interface SignEcfRequest {
  /** Must be the current tenant context's Organization, as custody requires. */
  organizationId: Types.ObjectId;
  invoice: UnsignedEcfInvoice;
  /** Who or what asked, for the signing log: `user:<id>`, `apiClient:<id>` or `system:<job name>`. */
  actor: string;
}

export interface SignRfceRequest {
  /** Must be the current tenant context's Organization, as custody requires. */
  organizationId: Types.ObjectId;
  /** The signed type-32 e-CF to summarize, as `sign` returned it. */
  signedEcf: GeneratedEcf;
  actor: string;
}

export interface EcfSigningDependencies {
  custody: Pick<CertificateCustody, 'sign'>;
  now: () => Date;
}

export function createEcfSigning({ custody, now }: EcfSigningDependencies) {
  /** The key signs only for its own Organization; the document must not claim another issuer. */
  async function assertIssuer(organizationId: Types.ObjectId, issuerRnc: string): Promise<void> {
    const organization = await Organization.findById(organizationId).select('rnc');
    if (!organization) throw new Error(`Organization ${String(organizationId)} does not exist`);
    if (issuerRnc !== organization.rnc) {
      throw new EcfInvoiceError([
        { path: 'issuer.rnc', message: 'is not the RNC of the Organization signing it' },
      ]);
    }
  }

  /**
   * Generates and signs `invoice` as the Organization: `FechaHoraFirma` is now, and the signing is
   * recorded under the invoice's e-NCF. Throws `EcfInvoiceError` for an invoice that cannot be
   * generated or that names another taxpayer as its issuer (custody is not asked to sign either),
   * and custody's `SigningRefusedError` when the Organization has no valid certificate.
   */
  async function sign({ organizationId, invoice, actor }: SignEcfRequest): Promise<GeneratedEcf> {
    const generated = generateEcfXml({ ...invoice, signedAt: now() });
    await assertIssuer(organizationId, invoice.issuer.rnc);

    const xml = await signXml(generated.xml, (digest) =>
      custody.sign({ organizationId, digest, documentRef: invoice.encf, actor }),
    );
    return { fileName: generated.fileName, xml };
  }

  /**
   * Builds and signs the summary (RFCE) DGII receives for a signed type-32 e-CF under DOP 250,000,
   * recorded in the signing log as `<e-NCF> RFCE`. Throws `RfceError` for any other document.
   */
  async function signRfce({
    organizationId,
    signedEcf,
    actor,
  }: SignRfceRequest): Promise<GeneratedEcf> {
    const rfce = buildRfce(signedEcf.xml);
    const { encf, issuerRnc } = ecfFacts(rfce.xml);
    await assertIssuer(organizationId, issuerRnc);
    const xml = await signXml(rfce.xml, (digest) =>
      custody.sign({ organizationId, digest, documentRef: `${encf} RFCE`, actor }),
    );
    return { fileName: rfce.fileName, xml };
  }

  return { sign, signRfce };
}

export type EcfSigning = ReturnType<typeof createEcfSigning>;
