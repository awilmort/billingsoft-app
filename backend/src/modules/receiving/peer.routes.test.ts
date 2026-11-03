import type { Express } from 'express';
import mongoose, { type Types } from 'mongoose';
import { pino } from 'pino';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, type TestClock } from '../../../test/app';
import { createTestP12, TEST_P12_PASSWORD, type TestP12 } from '../../../test/certificates';
import { useTestDatabase } from '../../../test/database';
import type { LocalDataKeys } from '../../../test/dataKeys';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import { createOrganization } from '../../../test/fixtures';
import { draftFor, issuingServices, recordRanges } from '../../../test/issuing';
import { OUTSIDE_ISSUER, signedAcecf, signedEcfFrom } from '../../../test/peers';
import { verifiesXmlSignature } from '../../../test/xmlSignature';
import { User } from '../users/user.model';
import { runWithTenant } from '../../tenancy/tenantContext';
import {
  createCertificateCustody,
  type CertificateCustody,
} from '../certificates/certificateCustody';
import { SigningEvent } from '../certificates/signingEvent.model';
import { SetDocument } from '../certification/certification.model';
import { Organization } from '../organizations/organization.model';
import type { AcecfInput } from './acecf';
import { BuyerApproval } from './buyerApproval.model';
import { MAX_PEER_XML_BYTES } from './peer.routes';
import { parsePeerXml, readReceivedEcf } from './peerXml';
import { ReceivedDocument } from './receivedDocument.model';
import { createPeerReceiver } from './receiver.service';

useTestDatabase();

/** The BillingSoft client the documents are addressed to. */
const BUYER_RNC = '101000001';

let app: Express;
let clock: TestClock;
let dataKeys: LocalDataKeys;
let custody: CertificateCustody;

beforeEach(() => {
  ({ app, clock, dataKeys } = buildTestApp());
  custody = createCertificateCustody({
    dataKeys,
    logger: pino({ level: 'silent' }),
    now: clock.now,
  });
});

/** An Organization with its own certificate, uploaded through custody. */
async function organizationWithCertificate(
  rnc: string,
  certificate = createTestP12({ keyName: rnc }),
) {
  const organizationId = await createOrganization(rnc);
  const uploadedBy = (await User.create({ email: `admin@${rnc}.example.com`, name: 'Admin' }))._id;
  await runWithTenant(organizationId, () =>
    custody.upload({ p12: certificate.p12, password: TEST_P12_PASSWORD, uploadedBy }),
  );
  return { organizationId, certificate };
}

/** Sends `xml` as DGII's services do: the multipart field `xml`. */
const send = (path: string, xml: string) =>
  request(app)
    .post(path)
    .attach('xml', Buffer.from(xml), { filename: 'documento.xml', contentType: 'text/xml' });

const sendEcf = (xml: string) => send('/fe/recepcion/api/ecf', xml);
const sendApproval = (xml: string) => send('/fe/aprobacioncomercial/api/ecf', xml);

const stored = (organizationId: Types.ObjectId) =>
  runWithTenant(organizationId, () => ReceivedDocument.find().lean());

/** The ARECF's state and reason code. */
const acknowledgment = (arecf: string) => ({
  state: /<Estado>(\d)<\/Estado>/.exec(arecf)?.[1],
  reason: /<CodigoMotivoNoRecibido>(\d)</.exec(arecf)?.[1],
});

describe('POST /fe/recepcion/api/ecf', () => {
  it('receives an e-CF for an Organization: stores it and answers its signed ARECF', async () => {
    const { organizationId, certificate } = await organizationWithCertificate(BUYER_RNC);
    const ecf = await signedEcfFrom(BUYER_RNC);

    const res = await sendEcf(ecf);

    expect(res.status).toBe(200);
    expect(res.type).toBe('application/xml');
    const arecf = res.text;
    expect(acknowledgment(arecf)).toEqual({ state: '0', reason: undefined });
    expect(arecf).toContain(
      `<RNCEmisor>${OUTSIDE_ISSUER.rnc}</RNCEmisor><RNCComprador>${BUYER_RNC}</RNCComprador><eNCF>E310000000042</eNCF>`,
    );
    expect(arecf).toContain('<FechaHoraAcuseRecibo>06-10-2026 08:00:00</FechaHoraAcuseRecibo>');
    expect(verifiesXmlSignature(arecf, certificate.certificateDer)).toBe(true);
    expect(await dgiiXsdErrors('ARECF', arecf, { signed: true })).toEqual([]);

    const [document] = await stored(organizationId);
    expect(document).toMatchObject({
      organizationId,
      documentType: '31',
      encf: 'E310000000042',
      issuerRnc: OUTSIDE_ISSUER.rnc,
      issuerName: 'Suplidora Externa, S.R.L.',
      issuedOn: '2026-10-22',
      fileName: `${OUTSIDE_ISSUER.rnc}E310000000042.xml`,
      xml: ecf,
      acknowledgmentXml: arecf,
      receivedAt: clock.now(),
      retainUntil: new Date('2036-10-22T00:00:00Z'),
    });
    expect(String(document!.total)).toBe('2950.00');
    expect(document!.securityCode).toHaveLength(6);

    const [signing] = await runWithTenant(organizationId, () => SigningEvent.find().lean());
    expect(signing).toMatchObject({
      documentRef: `ARECF ${OUTSIDE_ISSUER.rnc} E310000000042`,
      actor: 'system:peer-receiver',
      outcome: 'signed',
    });
  });

  it('stores the document under its buyer only', async () => {
    const buyer = await organizationWithCertificate(BUYER_RNC);
    const other = await organizationWithCertificate('101000002');

    expect((await sendEcf(await signedEcfFrom(BUYER_RNC))).status).toBe(200);

    expect(await stored(buyer.organizationId)).toHaveLength(1);
    expect(await stored(other.organizationId)).toEqual([]);
  });

  it('matches DGII’s path regardless of case', async () => {
    await organizationWithCertificate(BUYER_RNC);

    const res = await send('/FE/Recepcion/API/ecf', await signedEcfFrom(BUYER_RNC));

    expect(res.status).toBe(200);
  });

  it('refuses, storing nothing, an e-CF whose buyer is not an active Organization', async () => {
    const { organizationId } = await organizationWithCertificate('101000002');
    await Organization.updateOne({ _id: organizationId }, { isActive: false });

    const unknown = await sendEcf(await signedEcfFrom(BUYER_RNC));
    const inactive = await sendEcf(await signedEcfFrom('101000002'));

    for (const res of [unknown, inactive]) {
      expect(res.status).toBe(400);
      expect(res.text).toBe('Este servicio no recibe documentos para ese RNC.');
    }
    expect(await mongoose.connection.db!.collection('receiveddocuments').countDocuments()).toBe(0);
  });

  describe('acknowledges as not received, storing nothing,', () => {
    let organizationId: Types.ObjectId;
    let certificate: TestP12;
    beforeEach(async () => {
      ({ organizationId, certificate } = await organizationWithCertificate(BUYER_RNC));
    });

    it.each([
      [
        'an e-CF not in DGII’s format (code 1)',
        async () =>
          (await signedEcfFrom(BUYER_RNC)).replace(
            /<RazonSocialEmisor>[^<]*<\/RazonSocialEmisor>/,
            '',
          ),
        '1',
      ],
      [
        'an e-CF changed after it was signed (code 2)',
        async () => (await signedEcfFrom(BUYER_RNC)).replace('2950.00', '29.50'),
        '2',
      ],
      [
        'an unsigned e-CF (code 2)',
        async () => (await signedEcfFrom(BUYER_RNC)).replace(/<Signature[\s\S]*<\/Signature>/, ''),
        '2',
      ],
    ])('%s', async (_case, ecf, code) => {
      const res = await sendEcf(await ecf());

      expect(res.status).toBe(200);
      expect(acknowledgment(res.text)).toEqual({ state: '1', reason: code });
      expect(verifiesXmlSignature(res.text, certificate.certificateDer)).toBe(true);
      expect(await dgiiXsdErrors('ARECF', res.text, { signed: true })).toEqual([]);
      expect(await stored(organizationId)).toEqual([]);
    });

    it('an e-CF received before (code 3), keeping the first', async () => {
      const ecf = await signedEcfFrom(BUYER_RNC);
      const first = await sendEcf(ecf);

      const again = await sendEcf(ecf);

      expect(acknowledgment(again.text)).toEqual({ state: '1', reason: '3' });
      const documents = await stored(organizationId);
      expect(documents).toHaveLength(1);
      expect(documents[0]!.acknowledgmentXml).toBe(first.text);
    });

    it('all but one of the same e-CF sent at once (code 3)', async () => {
      const ecf = await signedEcfFrom(BUYER_RNC);

      const answers = await Promise.all(Array.from({ length: 5 }, () => sendEcf(ecf)));

      const states = answers.map((res) => acknowledgment(res.text));
      expect(states.filter((s) => s.state === '0')).toHaveLength(1);
      expect(states.filter((s) => s.reason === '3')).toHaveLength(4);
      expect(await stored(organizationId)).toHaveLength(1);
    });
  });

  it('receives the same e-NCF from two different issuers as two documents', async () => {
    const { organizationId } = await organizationWithCertificate(BUYER_RNC);
    const otherIssuer = { rnc: '130000010', certificate: createTestP12({ keyName: 'peer-2' }) };

    await sendEcf(await signedEcfFrom(BUYER_RNC));
    const res = await sendEcf(await signedEcfFrom(BUYER_RNC, { issuer: otherIssuer }));

    expect(acknowledgment(res.text).state).toBe('0');
    expect(await stored(organizationId)).toHaveLength(2);
  });

  it('answers 503, storing nothing, while the buyer has no certificate to acknowledge with', async () => {
    const organizationId = await createOrganization(BUYER_RNC);

    const res = await sendEcf(await signedEcfFrom(BUYER_RNC));

    expect(res.status).toBe(503);
    expect(res.text).toMatch(/no puede acusar recibo/);
    expect(await stored(organizationId)).toEqual([]);
  });

  describe('answers 400 for', () => {
    it.each([
      ['no xml field', () => request(app).post('/fe/recepcion/api/ecf').field('archivo', '<ECF/>')],
      [
        'a body that is not a form',
        () =>
          request(app).post('/fe/recepcion/api/ecf').set('Content-Type', 'text/xml').send('<ECF/>'),
      ],
      ['malformed XML', () => sendEcf('<ECF><Encabezado></ECF>')],
      ['a DOCTYPE', () => sendEcf('<!DOCTYPE ECF><ECF/>')],
      ['another format', () => sendEcf('<ACECF/>')],
      ['an e-CF naming no buyer', () => sendEcf('<ECF><Encabezado/></ECF>')],
    ])('%s', async (_case, call) => {
      await organizationWithCertificate(BUYER_RNC);

      const res = await call();

      expect(res.status).toBe(400);
      expect(res.type).toBe('text/plain');
    });
  });

  it('answers 413 for a document over the size limit', async () => {
    const res = await sendEcf(`<ECF>${'x'.repeat(MAX_PEER_XML_BYTES)}</ECF>`);

    expect(res.status).toBe(413);
  });

  it('needs none of the browser API’s edge secret, session or CSRF headers', async () => {
    await organizationWithCertificate(BUYER_RNC);

    const res = await sendEcf(await signedEcfFrom(BUYER_RNC));

    expect(res.status).toBe(200);
  });
});

describe('POST /fe/aprobacioncomercial/api/ecf', () => {
  /** BillingSoft's client, the issuer here, and the buyer of its sample documents. */
  const ISSUER_RNC = '131000001';
  const BUYER = { rnc: '101000002', certificate: createTestP12({ keyName: 'buyer' }) };

  let organizationId: Types.ObjectId;
  let issued: { _id: Types.ObjectId; encf: string };
  let approval: AcecfInput;

  beforeEach(async () => {
    ({ organizationId } = await organizationWithCertificate(ISSUER_RNC));
    const { sequences, issuing } = issuingServices(custody, pino({ level: 'silent' }), clock.now);
    await recordRanges(sequences, organizationId);
    issued = await runWithTenant(organizationId, () =>
      issuing.issue({ draft: draftFor(ISSUER_RNC, '31'), actor: 'system:test' }),
    );
    approval = {
      issuerRnc: ISSUER_RNC,
      encf: issued.encf,
      issuedOn: '2026-10-22',
      total: '2950.00',
      buyerRnc: BUYER.rnc,
      decision: 'approved',
      at: new Date('2026-10-23T13:00:00Z'),
    };
  });

  const approvals = () => runWithTenant(organizationId, () => BuyerApproval.find().lean());
  const sendSigned = async (input: AcecfInput) =>
    sendApproval(await signedAcecf(input, BUYER.certificate));

  it("records a buyer's approval on the document it names", async () => {
    const xml = await signedAcecf(approval, BUYER.certificate);

    const res = await sendApproval(xml);

    expect(res.status).toBe(200);
    expect(res.text).toBe('');
    const [recorded] = await approvals();
    expect(recorded).toMatchObject({
      organizationId,
      documentId: issued._id,
      encf: issued.encf,
      buyerRnc: BUYER.rnc,
      decision: 'approved',
      decidedAt: '23-10-2026 09:00:00',
      xml,
      receivedAt: clock.now(),
    });
    expect(recorded!.reason).toBeUndefined();
  });

  it('records a rejection with its reason', async () => {
    const res = await sendSigned({ ...approval, decision: 'rejected', reason: 'No solicitado' });

    expect(res.status).toBe(200);
    expect(await approvals()).toMatchObject([{ decision: 'rejected', reason: 'No solicitado' }]);
  });

  it('answers the same decision sent again as recorded, keeping one', async () => {
    await sendSigned(approval);

    expect((await sendSigned(approval)).status).toBe(200);
    expect(await approvals()).toHaveLength(1);
  });

  it('refuses a second, different decision', async () => {
    await sendSigned(approval);

    const res = await sendSigned({ ...approval, decision: 'rejected', reason: 'Cambié de idea' });

    expect(res.status).toBe(400);
    expect(res.text).toBe('El comprador ya decidió sobre este e-CF.');
    expect(await approvals()).toMatchObject([{ decision: 'approved' }]);
  });

  it('records one decision when several arrive at once', async () => {
    const answers = await Promise.all(Array.from({ length: 5 }, () => sendSigned(approval)));

    expect(answers.map((res) => res.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await approvals()).toHaveLength(1);
  });

  describe('refuses, recording nothing,', () => {
    it.each([
      [
        'an e-NCF the issuer never issued',
        { encf: 'E310000000999' },
        'Factura no encontrada para esta aprobación comercial.',
      ],
      [
        'another buyer',
        { buyerRnc: '101000009' },
        'El RNC del comprador no coincide con el del e-CF.',
      ],
      [
        'another date',
        { issuedOn: '2026-10-21' },
        'La fecha de emisión no coincide con la del e-CF.',
      ],
      ['another total', { total: '2950.01' }, 'El monto total no coincide con el del e-CF.'],
      [
        'an issuer that is not an active Organization',
        { issuerRnc: '131000999' },
        'Este servicio no recibe documentos para ese RNC.',
      ],
    ] as const)('an approval naming %s', async (_case, change, message) => {
      const res = await sendSigned({ ...approval, ...change });

      expect(res.status).toBe(400);
      expect(res.text).toBe(message);
      expect(await approvals()).toEqual([]);
    });

    it('an approval changed after it was signed', async () => {
      const xml = (await signedAcecf(approval, BUYER.certificate)).replace(
        '<Estado>1<',
        '<Estado>2<',
      );

      const res = await sendApproval(
        xml.replace('</Estado>', '</Estado><DetalleMotivoRechazo>x</DetalleMotivoRechazo>'),
      );

      expect(res.status).toBe(400);
      expect(res.text).toBe('La firma de la aprobación comercial no es válida.');
      expect(await approvals()).toEqual([]);
    });

    it('a rejection without its reason', async () => {
      const xml = (await signedAcecf(approval, BUYER.certificate)).replace(
        '<Estado>1<',
        '<Estado>2<',
      );

      const res = await sendApproval(xml);

      expect(res.status).toBe(400);
      expect(res.text).toBe(
        'La aprobación comercial no cumple el formato de la DGII: DetalleMotivoRechazo.',
      );
    });

    it('a document that is not an ACECF', async () => {
      const res = await sendApproval(await signedEcfFrom(BUYER_RNC));

      expect(res.status).toBe(400);
      expect(res.text).toBe('El XML no es un ACECF.');
    });
  });

  describe('for the e-CFs of DGII’s certification tests (the data set of step 2)', () => {
    const TEST_ENCF = 'E310000000555';

    /** A test document the Organization sent DGII, kept by the wizard apart from issued ones. */
    async function keepTestDocument(
      tenant: Types.ObjectId,
      { encf = TEST_ENCF, kind = 'ecf' }: { encf?: string; kind?: 'ecf' | 'acecf' } = {},
    ) {
      const xml = await signedEcfFrom(BUYER.rnc, {
        encf,
        issuer: { rnc: ISSUER_RNC, certificate: BUYER.certificate },
      });
      await runWithTenant(tenant, () =>
        SetDocument.create({
          set: 'data',
          key: encf,
          kind,
          type: '31',
          fileName: `${ISSUER_RNC}${encf}.xml`,
          xml,
          status: 'accepted',
        }),
      );
      const sent = readReceivedEcf(parsePeerXml(xml, 'ECF'));
      return {
        ...approval,
        encf,
        issuedOn: sent.issuedOn,
        total: Number(sent.total).toFixed(2),
        buyerRnc: sent.buyerRnc,
      };
    }

    it('answers an approval as recorded, keeping nothing', async () => {
      const testApproval = await keepTestDocument(organizationId);

      const res = await sendSigned(testApproval);

      expect(res.status).toBe(200);
      expect(await approvals()).toEqual([]);
    });

    it('answers the same approval again, and a different decision, as recorded too', async () => {
      const testApproval = await keepTestDocument(organizationId);
      await sendSigned(testApproval);

      const again = await sendSigned(testApproval);
      const changed = await sendSigned({ ...testApproval, decision: 'rejected', reason: 'Otra' });

      expect([again.status, changed.status]).toEqual([200, 200]);
    });

    it.each([
      [
        'another buyer',
        { buyerRnc: '101000009' },
        'El RNC del comprador no coincide con el del e-CF.',
      ],
      [
        'another date',
        { issuedOn: '2026-01-01' },
        'La fecha de emisión no coincide con la del e-CF.',
      ],
      ['another total', { total: '1.00' }, 'El monto total no coincide con el del e-CF.'],
    ] as const)('still refuses an approval naming %s', async (_case, change, message) => {
      const testApproval = await keepTestDocument(organizationId);

      const res = await sendSigned({ ...testApproval, ...change });

      expect(res.status).toBe(400);
      expect(res.text).toBe(message);
    });

    it('does not take a document of the approvals set (kind acecf) for one', async () => {
      const testApproval = await keepTestDocument(organizationId, { kind: 'acecf' });

      const res = await sendSigned(testApproval);

      expect(res.status).toBe(400);
      expect(res.text).toBe('Factura no encontrada para esta aprobación comercial.');
    });

    it('does not take another Organization’s test document for the issuer’s', async () => {
      const { organizationId: other } = await organizationWithCertificate('101000007');
      const testApproval = await keepTestDocument(other);

      const res = await sendSigned(testApproval);

      expect(res.status).toBe(400);
      expect(res.text).toBe('Factura no encontrada para esta aprobación comercial.');
    });
  });

  describe('logs why it refused an approval, with the document it was about,', () => {
    /** The receiver the routes use, with a logger that keeps what it is told. */
    function receiverLogging() {
      const lines: Record<string, unknown>[] = [];
      const logger = pino(
        { level: 'info' },
        {
          write: (line: string) => {
            lines.push(JSON.parse(line) as Record<string, unknown>);
          },
        },
      );
      return { receiver: createPeerReceiver({ custody, logger, now: clock.now }), lines };
    }

    it('for an e-NCF the issuer never issued', async () => {
      const { receiver, lines } = receiverLogging();
      const xml = await signedAcecf({ ...approval, encf: 'E310000000999' }, BUYER.certificate);

      const answer = await receiver.receiveApproval(xml);

      expect(answer.outcome).toBe('refused');
      expect(lines).toContainEqual(
        expect.objectContaining({
          audit: 'peer_approval_refused',
          issuerRnc: ISSUER_RNC,
          buyerRnc: BUYER.rnc,
          encf: 'E310000000999',
          reason: 'Factura no encontrada para esta aprobación comercial.',
        }),
      );
    });

    it('for a decision that contradicts the earlier one', async () => {
      const { receiver, lines } = receiverLogging();
      await receiver.receiveApproval(await signedAcecf(approval, BUYER.certificate));

      await receiver.receiveApproval(
        await signedAcecf(
          { ...approval, decision: 'rejected', reason: 'Cambié' },
          BUYER.certificate,
        ),
      );

      expect(lines).toContainEqual(
        expect.objectContaining({
          audit: 'peer_approval_refused',
          encf: issued.encf,
          reason: 'El comprador ya decidió sobre este e-CF.',
        }),
      );
    });

    it('for an issuer that is not an active Organization', async () => {
      const { receiver, lines } = receiverLogging();
      const xml = await signedAcecf({ ...approval, issuerRnc: '131000999' }, BUYER.certificate);

      await receiver.receiveApproval(xml);

      expect(lines).toContainEqual(
        expect.objectContaining({
          audit: 'peer_approval_refused',
          issuerRnc: '131000999',
          reason: 'Este servicio no recibe documentos para ese RNC.',
        }),
      );
    });

    it('but logs no refusal for an approval it recorded', async () => {
      const { receiver, lines } = receiverLogging();

      await receiver.receiveApproval(await signedAcecf(approval, BUYER.certificate));

      expect(lines.filter(({ audit }) => audit === 'peer_approval_refused')).toEqual([]);
    });
  });
});
