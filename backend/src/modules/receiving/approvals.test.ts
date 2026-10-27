import type { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { TestClock } from '../../../test/app';
import type { TestP12 } from '../../../test/certificates';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import { FakeDgii } from '../../../test/fakeDgii';
import { FakePeer, fetchByHost, PEER_HOST } from '../../../test/fakePeer';
import { createIssuer, createUser } from '../../../test/fixtures';
import { OUTSIDE_ISSUER, signedEcfFrom } from '../../../test/peers';
import { verifiesXmlSignature } from '../../../test/xmlSignature';
import { runWithTenant } from '../../tenancy/tenantContext';
import {
  createCertificateCustody,
  type CertificateCustody,
} from '../certificates/certificateCustody';
import { SigningEvent } from '../certificates/signingEvent.model';
import { createDgiiClient } from '../dgii/dgiiClient';
import { createDgiiSessions } from '../dgii/sessions';
import { createDirectory } from '../directory/directory.service';
import { DirectoryEntry } from '../directory/directoryEntry.model';
import { ApprovalDelivery } from './approvalDelivery.model';
import {
  createApprovals,
  DELIVERY_GIVE_UP_MS,
  retryDelay,
  type Approvals,
} from './approvals.service';
import { createPeerClient } from './peerClient';
import { ReceivedDocument } from './receivedDocument.model';
import { createPeerReceiver } from './receiver.service';

useTestDatabase();

const BUYER_RNC = '101000001';
const MINUTE = 60_000;
const logger = pino({ level: 'silent' });

let clock: TestClock;
let custody: CertificateCustody;
let dgii: FakeDgii;
let peer: FakePeer;
let approvals: Approvals;
let receive: (xml: string) => Promise<unknown>;
let organizationId: Types.ObjectId;
let certificate: TestP12;
let userId: Types.ObjectId;

beforeEach(async () => {
  clock = new TestClock(new Date('2026-10-23T14:00:00Z'));
  dgii = new FakeDgii();
  peer = new FakePeer();
  const fetch = fetchByHost({ 'ecf.dgii.gov.do': dgii.fetch, [PEER_HOST]: peer.fetch });
  custody = createCertificateCustody({ dataKeys: new LocalDataKeys(), logger, now: clock.now });
  const environment = 'testecf';
  const sessions = createDgiiSessions({ environment, custody, now: clock.now, fetch });
  const client = createDgiiClient({ environment, sessions, fetch });
  approvals = createApprovals({
    custody,
    dgii: client,
    directory: createDirectory({ environment, client, logger, now: clock.now }),
    peers: createPeerClient({ fetch }),
    logger,
    now: clock.now,
  });
  receive = createPeerReceiver({ custody, logger, now: clock.now }).receiveEcf;

  ({ organizationId, certificate } = await createIssuer(custody, dgii, BUYER_RNC));
  userId = await createUser('compras@example.com', 'Carla');
  // The issuer, in BillingSoft's directory cache and in DGII's directory (asked once it is stale).
  await DirectoryEntry.create({
    environment,
    rnc: OUTSIDE_ISSUER.rnc,
    name: 'Suplidora Externa, S.R.L.',
    receptionUrl: `https://${PEER_HOST}`,
    approvalUrl: `https://${PEER_HOST}`,
    refreshedAt: clock.now(),
  });
  dgii.lookups.set('consultadirectorio', [
    {
      nombre: 'Suplidora Externa, S.R.L.',
      rnc: OUTSIDE_ISSUER.rnc,
      urlRecepcion: `https://${PEER_HOST}`,
      urlAceptacion: `https://${PEER_HOST}`,
    },
  ]);
});

const inTenant = <T>(fn: () => Promise<T>, org = organizationId) => runWithTenant(org, fn);

/** A document the outside issuer sent the Organization, received through the peer receiver. */
async function received(encf = 'E310000000042') {
  await receive(await signedEcfFrom(BUYER_RNC, { encf }));
  return (await inTenant(() => ReceivedDocument.findOne({ encf })))!;
}

const decide = (
  id: Types.ObjectId,
  decision: 'approved' | 'rejected' = 'approved',
  reason?: string,
) => inTenant(() => approvals.decide({ receivedDocumentId: id, decision, reason, userId }));

const deliveries = async (id: Types.ObjectId) =>
  Object.fromEntries(
    (await inTenant(() => ApprovalDelivery.find({ receivedDocumentId: id }).lean())).map(
      (delivery) => [delivery.target, delivery],
    ),
  );

describe('decide', () => {
  it('approves: signs the ACECF and delivers it to DGII and to the issuer', async () => {
    const document = await received();

    await decide(document._id);

    const { approval } = (await inTenant(() => ReceivedDocument.findById(document._id).lean()))!;
    expect(approval).toMatchObject({
      decision: 'approved',
      decidedAt: clock.now(),
      decidedBy: userId,
    });
    expect(approval!.reason).toBeUndefined();
    const acecf = approval!.xml;
    expect(acecf).toContain(
      `<RNCEmisor>${OUTSIDE_ISSUER.rnc}</RNCEmisor><eNCF>E310000000042</eNCF>` +
        '<FechaEmision>22-10-2026</FechaEmision><MontoTotal>2950.00</MontoTotal>' +
        `<RNCComprador>${BUYER_RNC}</RNCComprador><Estado>1</Estado>`,
    );
    expect(verifiesXmlSignature(acecf, certificate.certificateDer)).toBe(true);
    expect(await dgiiXsdErrors('ACECF', acecf, { signed: true })).toEqual([]);

    const [toDgii] = dgii.callsTo('aprobacioncomercial');
    expect(toDgii).toMatchObject({
      rnc: BUYER_RNC,
      xml: acecf,
      fileName: `${BUYER_RNC}E310000000042.xml`,
    });
    const [toIssuer] = peer.approvalsReceived();
    expect(toIssuer).toMatchObject({
      method: 'POST',
      xml: acecf,
      fileName: `${BUYER_RNC}E310000000042.xml`,
    });

    const { dgii: atDgii, issuer } = await deliveries(document._id);
    expect(atDgii).toMatchObject({ status: 'delivered', attempts: 1, deliveredAt: clock.now() });
    expect(atDgii!.messages).toEqual([]);
    expect(issuer).toMatchObject({ status: 'delivered', attempts: 1, deliveredAt: clock.now() });

    const signings = await inTenant(() => SigningEvent.find({ documentRef: /^ACECF/ }).lean());
    expect(signings).toMatchObject([
      { documentRef: `ACECF ${OUTSIDE_ISSUER.rnc} E310000000042`, actor: `user:${String(userId)}` },
    ]);
  });

  it('rejects with the reason in the ACECF', async () => {
    const document = await received();

    await decide(document._id, 'rejected', 'Mercancía no recibida');

    const [toDgii] = dgii.callsTo('aprobacioncomercial');
    expect(toDgii!.xml).toContain(
      '<Estado>2</Estado><DetalleMotivoRechazo>Mercancía no recibida</DetalleMotivoRechazo>',
    );
  });

  it('decides once: a second decision is refused and nothing more is sent', async () => {
    const document = await received();
    await decide(document._id);

    await expect(decide(document._id, 'rejected', 'Otra idea')).rejects.toMatchObject({
      status: 409,
    });

    expect(dgii.callsTo('aprobacioncomercial')).toHaveLength(1);
    expect(peer.approvalsReceived()).toHaveLength(1);
  });

  it('records one decision of several taken at once', async () => {
    const document = await received();

    const results = await Promise.allSettled(Array.from({ length: 4 }, () => decide(document._id)));

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(Object.keys(await deliveries(document._id))).toEqual(['dgii', 'issuer']);
    expect(dgii.callsTo('aprobacioncomercial')).toHaveLength(1);
  });

  it('authenticates with the issuer first when it declares an authentication service', async () => {
    peer.requiresAuthentication = true;
    await DirectoryEntry.updateOne(
      { rnc: OUTSIDE_ISSUER.rnc },
      { authenticationUrl: `https://${PEER_HOST}` },
    );
    const document = await received();

    await decide(document._id);

    expect(peer.calls.map((call) => call.path)).toEqual([
      '/fe/autenticacion/api/semilla',
      '/fe/autenticacion/api/validacioncertificado',
      '/fe/aprobacioncomercial/api/ecf',
    ]);
    expect(peer.approvalsReceived()[0]!.authorization).toMatch(/^bearer /);
    expect((await deliveries(document._id)).issuer).toMatchObject({ status: 'delivered' });
    const semilla = await inTenant(() =>
      SigningEvent.findOne({ documentRef: `semilla ${OUTSIDE_ISSUER.rnc}` }).lean(),
    );
    expect(semilla).toMatchObject({ actor: 'system:approval-delivery', outcome: 'signed' });
  });

  it('answers 404 for another Organization’s document', async () => {
    const document = await received();
    const { organizationId: other } = await createIssuer(custody, dgii, '101000002');

    await expect(
      inTenant(
        () => approvals.decide({ receivedDocumentId: document._id, decision: 'approved', userId }),
        other,
      ),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('delivery', () => {
  it('tries an unreachable issuer again, later and later, while DGII has its copy', async () => {
    const document = await received();
    peer.failNext = new TypeError('fetch failed');

    await decide(document._id);

    const { dgii: atDgii, issuer } = await deliveries(document._id);
    expect(atDgii).toMatchObject({ status: 'delivered' });
    expect(issuer).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastAttemptAt: clock.now(),
      nextAttemptAt: new Date(clock.now().getTime() + MINUTE),
      messages: ['No se pudo conectar con el destinatario.'],
    });

    expect(await approvals.deliverDue()).toBe(0);
    clock.advance(MINUTE);
    expect(await approvals.deliverDue()).toBe(1);

    expect((await deliveries(document._id)).issuer).toMatchObject({
      status: 'delivered',
      attempts: 2,
      deliveredAt: clock.now(),
    });
    expect(peer.approvalsReceived()).toHaveLength(1);
  });

  it('backs off 1, 2, 4… minutes, up to an hour', async () => {
    expect([1, 2, 3, 4, 7, 8, 20].map(retryDelay)).toEqual(
      [1, 2, 4, 8, 60, 60, 60].map((minutes) => minutes * MINUTE),
    );
    const document = await received();
    peer.approvalStatuses.push(503, 503, 503);
    await decide(document._id);

    const waits: number[] = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      const { issuer } = await deliveries(document._id);
      waits.push(issuer!.nextAttemptAt!.getTime() - issuer!.lastAttemptAt!.getTime());
      clock.advance(issuer!.nextAttemptAt!.getTime() - clock.now().getTime());
      await approvals.deliverDue();
    }

    expect(waits).toEqual([1, 2, 4].map((minutes) => minutes * MINUTE));
    expect((await deliveries(document._id)).issuer).toMatchObject({
      status: 'delivered',
      attempts: 4,
    });
  });

  it('gives up 72 hours after it began trying', async () => {
    const document = await received();
    peer.approvalStatuses.push(503, 503, 503);
    await decide(document._id);
    const { issuer: first } = await deliveries(document._id);

    clock.advance(DELIVERY_GIVE_UP_MS - MINUTE);
    await approvals.deliverDue();
    expect((await deliveries(document._id)).issuer).toMatchObject({ status: 'pending' });

    clock.advance(MINUTE);
    await inTenant(() =>
      ApprovalDelivery.updateOne({ _id: first!._id }, { $set: { nextAttemptAt: clock.now() } }),
    );
    await approvals.deliverDue();

    const { issuer } = await deliveries(document._id);
    expect(issuer).toMatchObject({
      status: 'failed',
      attempts: 3,
      messages: ['Aprobación rechazada por el receptor'],
    });
    expect(issuer!.nextAttemptAt).toBeUndefined();
    expect(await approvals.deliverDue()).toBe(0);
  });

  it('takes a refusal by the issuer as final', async () => {
    const document = await received();
    peer.approvalStatuses.push(400);

    await decide(document._id);
    clock.advance(24 * 60 * MINUTE);
    await approvals.deliverDue();

    expect((await deliveries(document._id)).issuer).toMatchObject({
      status: 'refused',
      attempts: 1,
      messages: ['Aprobación rechazada por el receptor'],
    });
    expect(peer.approvalsReceived()).toHaveLength(1);
  });

  it('keeps trying an issuer DGII’s directory has no approval service for', async () => {
    await DirectoryEntry.deleteMany({});
    dgii.lookups.set('consultadirectorio', []);
    const document = await received();

    await decide(document._id);

    expect((await deliveries(document._id)).issuer).toMatchObject({
      status: 'pending',
      messages: [
        'El emisor no tiene un servicio de aprobación comercial en el directorio de la DGII.',
      ],
    });
  });

  it.each([
    [
      'as refused when DGII does not validate it',
      {
        mensaje: ['Factura no encontrada para esta Aprobación comercial.'],
        estado: '2',
        codigo: '2',
      },
      'refused',
    ],
    [
      'as pending when DGII asks for it again',
      {
        mensaje: ['No fue posible procesar la Aprobación comercial. Favor intentar nuevamente'],
        estado: '2',
        codigo: '2',
      },
      'pending',
    ],
  ])('records DGII’s answer %s', async (_case, answer, status) => {
    dgii.approvalAnswer = answer;
    const document = await received();

    await decide(document._id);

    expect((await deliveries(document._id)).dgii).toMatchObject({
      status,
      messages: answer.mensaje,
    });
  });

  it('tries DGII again when it cannot be reached', async () => {
    const document = await received();
    dgii.refuseNext = {
      service: 'aprobacioncomercial',
      status: 503,
      body: 'Servicio no disponible',
    };

    await decide(document._id);
    expect((await deliveries(document._id)).dgii).toMatchObject({
      status: 'pending',
      messages: ['Servicio no disponible'],
    });

    clock.advance(MINUTE);
    await approvals.deliverDue();
    expect((await deliveries(document._id)).dgii).toMatchObject({
      status: 'delivered',
      attempts: 2,
    });
  });

  it('delivers each Organization’s approvals with its own DGII session', async () => {
    const otherBuyer = '101000002';
    const { organizationId: other } = await createIssuer(custody, dgii, otherBuyer);
    const mine = await received();
    await receive(await signedEcfFrom(otherBuyer));
    const theirs = (await inTenant(() => ReceivedDocument.findOne(), other))!;
    dgii.refuseNext = { service: 'aprobacioncomercial', status: 503, body: 'x' };
    await decide(mine._id);
    dgii.refuseNext = { service: 'aprobacioncomercial', status: 503, body: 'x' };
    await inTenant(
      () => approvals.decide({ receivedDocumentId: theirs._id, decision: 'approved', userId }),
      other,
    );
    dgii.calls.length = 0;

    clock.advance(MINUTE);
    expect(await approvals.deliverDue()).toBe(2);

    expect(
      dgii
        .callsTo('aprobacioncomercial')
        .map((call) => call.rnc)
        .sort(),
    ).toEqual([BUYER_RNC, otherBuyer]);
  });
});

describe('retry', () => {
  it('tries a failed delivery again, for a fresh 72 hours', async () => {
    const document = await received();
    await decide(document._id);
    await inTenant(() =>
      ApprovalDelivery.updateOne(
        { receivedDocumentId: document._id, target: 'issuer' },
        { $set: { status: 'failed' }, $unset: { nextAttemptAt: 1 } },
      ),
    );
    clock.advance(100 * 60 * MINUTE);

    await inTenant(() => approvals.retry(document._id, 'issuer'));

    expect((await deliveries(document._id)).issuer).toMatchObject({
      status: 'delivered',
      pendingSince: clock.now(),
      attempts: 2,
    });
  });

  it('refuses a delivery that has not failed', async () => {
    const document = await received();
    await decide(document._id);

    await expect(inTenant(() => approvals.retry(document._id, 'dgii'))).rejects.toMatchObject({
      status: 409,
    });
  });
});
