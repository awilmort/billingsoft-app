import type { EcfType } from '@billingsoft/shared';
import { signXml } from '../src/modules/dgii/xmlSignature';
import type { UnsignedEcfInvoice } from '../src/modules/ecf/ecfSigning';
import { generateEcfXml } from '../src/modules/ecf/ecfXml';
import { buildAcecf, type AcecfInput } from '../src/modules/receiving/acecf';
import { createTestP12, type TestP12 } from './certificates';
import { unsignedInvoice } from './ecfInvoices';
import { signerFor } from './xmlSignature';

/** Other taxpayers, as BillingSoft's peer endpoints see them: their RNC and their certificate. */

export const OUTSIDE_ISSUER = { rnc: '130000009', certificate: createTestP12({ keyName: 'peer' }) };

/** An e-CF `issuer` issued to `buyerRnc` and signed, as its system would send it. */
export async function signedEcfFrom(
  buyerRnc: string,
  {
    type = '31',
    encf = `E${type}0000000042`,
    issuer = OUTSIDE_ISSUER,
    overrides = {},
  }: {
    type?: EcfType;
    encf?: string;
    issuer?: { rnc: string; certificate: TestP12 };
    overrides?: Partial<UnsignedEcfInvoice>;
  } = {},
): Promise<string> {
  const sample = unsignedInvoice(type);
  const { xml } = generateEcfXml({
    ...sample,
    encf,
    issuer: { ...sample.issuer, rnc: issuer.rnc, razonSocial: 'Suplidora Externa, S.R.L.' },
    buyer: { rnc: buyerRnc, razonSocial: 'Comprador en BillingSoft' },
    signedAt: new Date('2026-10-22T14:00:00Z'),
    ...overrides,
  });
  return signXml(xml, signerFor(issuer.certificate));
}

/** A buyer's commercial approval, signed with `certificate`. */
export function signedAcecf(input: AcecfInput, certificate = OUTSIDE_ISSUER.certificate) {
  return signXml(buildAcecf(input), signerFor(certificate));
}
