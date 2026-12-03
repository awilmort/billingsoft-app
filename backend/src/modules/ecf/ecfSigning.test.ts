import { DOMParser } from '@xmldom/xmldom';
import type { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestP12, TEST_P12_PASSWORD } from '../../../test/certificates';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import { MIXED_RATES, SINGLE_LINE, unsignedInvoice } from '../../../test/ecfInvoices';
import { createOrganization, createUser } from '../../../test/fixtures';
import { verifiesXmlSignature } from '../../../test/xmlSignature';
import { runWithTenant } from '../../tenancy/tenantContext';
import {
  createCertificateCustody,
  SigningRefusedError,
  type CertificateCustody,
} from '../certificates/certificateCustody';
import { SigningEvent } from '../certificates/signingEvent.model';
import { createEcfSigning, type EcfSigning, type UnsignedEcfInvoice } from './ecfSigning';
import { EcfInvoiceError } from './ecfInvoice';
import { generateEcfXml } from './ecfXml';
import { userActor } from '../../lib/actor';

useTestDatabase();

const BILLINGSOFT_RNC = '131000001';
const ACTOR = 'system:ecf-signing-test';
const certificate = createTestP12();

let custody: CertificateCustody;
let signing: EcfSigning;
let currentTime: Date;
let organizationId: Types.ObjectId;

beforeEach(async () => {
  currentTime = new Date('2026-10-22T14:05:09Z');
  const now = () => currentTime;
  custody = createCertificateCustody({
    dataKeys: new LocalDataKeys(),
    logger: pino({ level: 'silent' }),
    now,
  });
  signing = createEcfSigning({ custody, now });
  organizationId = await createOrganization(BILLINGSOFT_RNC, 'BillingSoft, S.R.L.');
});

/** Uploads the test certificate as the Organization's own, through custody. */
async function uploadCertificate() {
  const uploadedBy = await createUser('admin@billingsoft.net');
  await runWithTenant(organizationId, () =>
    custody.upload({
      p12: certificate.p12,
      password: TEST_P12_PASSWORD,
      uploadedBy: userActor(uploadedBy),
    }),
  );
}

const sign = (invoice: UnsignedEcfInvoice) =>
  runWithTenant(organizationId, () => signing.sign({ organizationId, invoice, actor: ACTOR }));

const signingEvents = () => runWithTenant(organizationId, () => SigningEvent.find().lean());

const rootChildren = (xml: string) =>
  Array.from(new DOMParser().parseFromString(xml, 'text/xml').documentElement!.childNodes).map(
    (node) => node.nodeName,
  );

describe('createEcfSigning, with the Organization’s uploaded certificate', () => {
  beforeEach(uploadCertificate);

  const ESCAPED_TEXT = [
    {
      ...SINGLE_LINE[0]!,
      name: `Plan "Pro" & <extras> l'été ©®€`,
      description: 'Línea uno\r\nLínea dos',
    },
  ];

  it.each([
    ['31', 'a single line', SINGLE_LINE],
    ['31', 'several lines at every rate', MIXED_RATES],
    ['31', 'text DGII escapes, and a CRLF', ESCAPED_TEXT],
    ['32', 'a single line', SINGLE_LINE],
    ['32', 'several lines at every rate', MIXED_RATES],
  ] as const)(
    'signs a type %s invoice with %s: valid against DGII’s XSD, and the signature verifies',
    async (type, _case, lines) => {
      const { fileName, xml } = await sign(unsignedInvoice(type, lines));

      expect(fileName).toBe(`${BILLINGSOFT_RNC}E${type}0000000001.xml`);
      expect(await dgiiXsdErrors(type, xml, { signed: true })).toEqual([]);
      expect(verifiesXmlSignature(xml, certificate.certificateDer)).toBe(true);
      expect(rootChildren(xml)).toEqual([
        'Encabezado',
        'DetallesItems',
        'FechaHoraFirma',
        'Signature',
      ]);
    },
  );

  it('embeds the uploaded certificate, and the signature fails for any other', async () => {
    const { xml } = await sign(unsignedInvoice('31', SINGLE_LINE));

    expect(xml).toContain(
      `<X509Certificate>${certificate.certificateDer.toString('base64')}</X509Certificate>`,
    );
    const other = createTestP12({ keyName: 'another taxpayer' });
    expect(verifiesXmlSignature(xml, other.certificateDer)).toBe(false);
  });

  it.each([
    ['an amount', '<MontoTotal>2950.00</MontoTotal>', '<MontoTotal>2950.01</MontoTotal>'],
    [
      'the buyer',
      '<RNCComprador>101000002</RNCComprador>',
      '<RNCComprador>101000003</RNCComprador>',
    ],
    [
      'the signing time',
      '<FechaHoraFirma>22-10-2026 10:05:09</FechaHoraFirma>',
      '<FechaHoraFirma>22-10-2026 10:05:10</FechaHoraFirma>',
    ],
  ])('no longer verifies once %s is changed', async (_case, original, altered) => {
    const { xml } = await sign(unsignedInvoice('31', SINGLE_LINE));

    expect(xml).toContain(original);
    expect(verifiesXmlSignature(xml.replace(original, altered), certificate.certificateDer)).toBe(
      false,
    );
  });

  it('dates the signature at the moment it signs, in Dominican time', async () => {
    currentTime = new Date('2026-12-31T23:59:59Z');

    const { xml } = await sign(unsignedInvoice('32', SINGLE_LINE));

    expect(xml).toContain('<FechaHoraFirma>31-12-2026 19:59:59</FechaHoraFirma>');
  });

  it('records the signing under the e-NCF, with who asked', async () => {
    await sign(unsignedInvoice('31', SINGLE_LINE, { encf: 'E310000000042' }));

    expect(await signingEvents()).toEqual([
      expect.objectContaining({ documentRef: 'E310000000042', actor: ACTOR, outcome: 'signed' }),
    ]);
  });

  it.each([
    [
      'an invoice that cannot be generated',
      unsignedInvoice('31', SINGLE_LINE, { encf: 'E320000000001' }),
      'encf',
    ],
    [
      'an invoice issued in another taxpayer’s name',
      unsignedInvoice('31', SINGLE_LINE, {
        issuer: { rnc: '101000001', razonSocial: 'Otra Empresa, S.A.', address: 'Santiago' },
      }),
      'issuer.rnc',
    ],
  ])('refuses %s without asking custody to sign', async (_case, invoice, path) => {
    const error = await sign(invoice).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(EcfInvoiceError);
    expect((error as EcfInvoiceError).issues.map((issue) => issue.path)).toContain(path);
    expect(await signingEvents()).toEqual([]);
  });

  describe('for an e-CF generated elsewhere', () => {
    const generated = (overrides: Partial<UnsignedEcfInvoice> = {}) =>
      generateEcfXml({
        ...unsignedInvoice('31', SINGLE_LINE, { encf: 'E310000000042', ...overrides }),
        signedAt: currentTime,
      });
    const signGenerated = (ecf: ReturnType<typeof generated>) =>
      runWithTenant(organizationId, () =>
        signing.signGenerated({ organizationId, ecf, actor: ACTOR }),
      );

    it('signs it as it is: valid against DGII’s XSD, and the signature verifies', async () => {
      const ecf = generated();

      const signed = await signGenerated(ecf);

      expect(signed.fileName).toBe(ecf.fileName);
      expect(signed.xml.replace(/<Signature[\s\S]*<\/Signature>/, '')).toBe(ecf.xml);
      expect(await dgiiXsdErrors('31', signed.xml, { signed: true })).toEqual([]);
      expect(verifiesXmlSignature(signed.xml, certificate.certificateDer)).toBe(true);
    });

    it('records the signing under its e-NCF, with who asked', async () => {
      await signGenerated(generated());

      expect(await signingEvents()).toEqual([
        expect.objectContaining({ documentRef: 'E310000000042', actor: ACTOR, outcome: 'signed' }),
      ]);
    });

    it('refuses a document issued in another taxpayer’s name without asking custody to sign', async () => {
      const ecf = generated({
        issuer: { rnc: '101000001', razonSocial: 'Otra Empresa, S.A.', address: 'Santiago' },
      });

      const error = await signGenerated(ecf).catch((err: unknown) => err);

      expect(error).toBeInstanceOf(EcfInvoiceError);
      expect(await signingEvents()).toEqual([]);
    });
  });
});

describe('createEcfSigning, without a certificate', () => {
  it('is refused by custody, and the refusal is recorded', async () => {
    await expect(sign(unsignedInvoice('31', SINGLE_LINE))).rejects.toThrow(SigningRefusedError);

    expect(await signingEvents()).toEqual([
      expect.objectContaining({ documentRef: 'E310000000001', outcome: 'no_active_certificate' }),
    ]);
  });
});
