import { describe, expect, it } from 'vitest';
import { createTestP12 } from '../../../test/certificates';
import { FakePeer, PEER_HOST } from '../../../test/fakePeer';
import { signerFor } from '../../../test/xmlSignature';
import { createPeerClient, PeerRequestError, peerUrl } from './peerClient';

const APPROVAL = { fileName: '101000001E310000000042.xml', xml: '<ACECF/>' };
const sign = signerFor(createTestP12());
const HOST = `https://${PEER_HOST}`;

describe('peerUrl', () => {
  it.each([
    ['https://peer.example.com', 'https://peer.example.com/fe/aprobacioncomercial/api/ecf'],
    ['https://peer.example.com/', 'https://peer.example.com/fe/aprobacioncomercial/api/ecf'],
    [
      'https://ecf.dgii.gov.do/testecf/emisorreceptor',
      'https://ecf.dgii.gov.do/testecf/emisorreceptor/fe/aprobacioncomercial/api/ecf',
    ],
    [
      ' https://peer.example.com/FE/AprobacionComercial/api/ecf ',
      'https://peer.example.com/FE/AprobacionComercial/api/ecf',
    ],
  ])('places the service path after %s', (host, url) => {
    expect(peerUrl(host, '/fe/aprobacioncomercial/api/ecf')).toBe(url);
  });
});

describe('sendApproval', () => {
  it('posts the ACECF as the multipart field `xml`, without a token when none is required', async () => {
    const peer = new FakePeer();

    await createPeerClient({ fetch: peer.fetch }).sendApproval(
      { approvalUrl: HOST },
      APPROVAL,
      sign,
    );

    expect(peer.calls).toEqual([
      {
        path: '/fe/aprobacioncomercial/api/ecf',
        method: 'POST',
        authorization: undefined,
        ...APPROVAL,
      },
    ]);
  });

  it('authenticates first with a declared authentication service', async () => {
    const peer = new FakePeer();
    peer.requiresAuthentication = true;

    await createPeerClient({ fetch: peer.fetch }).sendApproval(
      { approvalUrl: HOST, authenticationUrl: HOST },
      APPROVAL,
      sign,
    );

    expect(peer.calls.map((call) => call.path)).toEqual([
      '/fe/autenticacion/api/semilla',
      '/fe/autenticacion/api/validacioncertificado',
      '/fe/aprobacioncomercial/api/ecf',
    ]);
    expect(peer.calls[2]!.authorization).toMatch(/^bearer .+/);
  });

  it('authenticates at the service’s own host when it answers 401 without having declared it', async () => {
    const peer = new FakePeer();
    peer.requiresAuthentication = true;

    await createPeerClient({ fetch: peer.fetch }).sendApproval(
      { approvalUrl: HOST },
      APPROVAL,
      sign,
    );

    expect(peer.calls.map((call) => call.path)).toEqual([
      '/fe/aprobacioncomercial/api/ecf',
      '/fe/autenticacion/api/semilla',
      '/fe/autenticacion/api/validacioncertificado',
      '/fe/aprobacioncomercial/api/ecf',
    ]);
  });

  it('throws the service’s refusal', async () => {
    const peer = new FakePeer();
    peer.approvalStatuses.push(400);

    await expect(
      createPeerClient({ fetch: peer.fetch }).sendApproval({ approvalUrl: HOST }, APPROVAL, sign),
    ).rejects.toMatchObject(new PeerRequestError(400, 'Aprobación rechazada por el receptor'));
  });
});
