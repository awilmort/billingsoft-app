import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import { pino } from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestP12, TEST_P12_PASSWORD } from '../../../test/certificates';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { createOrganization, createUser } from '../../../test/fixtures';
import { signerFor, verifiesXmlSignature } from '../../../test/xmlSignature';
import { runWithTenant } from '../../tenancy/tenantContext';
import { createCertificateCustody } from '../certificates/certificateCustody';
import { SigningEvent } from '../certificates/signingEvent.model';
import { requestToken } from './authentication';
import { DgiiRequestError } from './http';
import type { DigestSigner } from './xmlSignature';
import { userActor } from '../../lib/actor';

useTestDatabase();

const SEMILLA = readFileSync(
  new URL('../../../test/fixtures/xmldsig/semilla.xml', import.meta.url),
  'utf8',
);
const TOKEN_RESPONSE = {
  token: 'eyJhbGciOi.token.firma',
  expira: '2026-10-22T05:30:00.000Z',
  expedido: '2026-10-22T04:30:00.000Z',
};

const xmlResponse = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/xml' } });
const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A DGII stand-in answering the semilla, then the validation, with these responses. */
function dgiiAnswering(...responses: Response[]) {
  return vi.fn<typeof fetch>(() => Promise.resolve(responses.shift()!));
}

const certificate = createTestP12();

const signDigest = signerFor(certificate);

/** The XML posted to `validarsemilla`, as DGII receives it. */
async function postedXml(dgii: ReturnType<typeof dgiiAnswering>): Promise<string> {
  const [, init] = dgii.mock.calls[1]!;
  const file = (init!.body as FormData).get('xml') as File;
  return file.text();
}

describe('requestToken', () => {
  it('exchanges a signed semilla for a token', async () => {
    const dgii = dgiiAnswering(xmlResponse(SEMILLA), jsonResponse(TOKEN_RESPONSE));

    const token = await requestToken({ environment: 'testecf', fetch: dgii }, signDigest);

    expect(token).toEqual({
      token: TOKEN_RESPONSE.token,
      issuedAt: new Date(TOKEN_RESPONSE.expedido),
      expiresAt: new Date(TOKEN_RESPONSE.expira),
    });
    expect(dgii.mock.calls.map(([url, init]) => [url, init?.method ?? 'GET'])).toEqual([
      ['https://ecf.dgii.gov.do/testecf/autenticacion/api/autenticacion/semilla', 'GET'],
      ['https://ecf.dgii.gov.do/testecf/autenticacion/api/autenticacion/validarsemilla', 'POST'],
    ]);
  });

  it("posts DGII's own semilla back, signed, as the multipart field `xml`", async () => {
    const dgii = dgiiAnswering(xmlResponse(SEMILLA), jsonResponse(TOKEN_RESPONSE));

    await requestToken({ environment: 'testecf', fetch: dgii }, signDigest);

    const posted = await postedXml(dgii);
    const document = new DOMParser().parseFromString(posted, 'text/xml');
    const valor = document.getElementsByTagName('valor')[0]!.textContent;
    expect(SEMILLA).toContain(`<valor>${valor}</valor>`);
    expect(document.documentElement!.lastChild!.nodeName).toBe('Signature');
    expect(verifiesXmlSignature(posted, certificate.certificateDer)).toBe(true);
  });

  it('talks to the configured DGII environment', async () => {
    const dgii = dgiiAnswering(xmlResponse(SEMILLA), jsonResponse(TOKEN_RESPONSE));

    await requestToken({ environment: 'certecf', fetch: dgii }, signDigest);

    expect(dgii.mock.calls.map(([url]) => url)).toEqual([
      'https://ecf.dgii.gov.do/certecf/autenticacion/api/autenticacion/semilla',
      'https://ecf.dgii.gov.do/certecf/autenticacion/api/autenticacion/validarsemilla',
    ]);
  });

  describe("passes DGII's refusal on, with DGII's own words,", () => {
    it('when the signature or certificate is refused', async () => {
      const dgii = dgiiAnswering(
        xmlResponse(SEMILLA),
        jsonResponse('Tipo de certificado no admitido', 400),
      );

      const error = await requestToken({ environment: 'testecf', fetch: dgii }, signDigest).catch(
        (err: unknown) => err,
      );

      expect(error).toBeInstanceOf(DgiiRequestError);
      expect(error).toMatchObject({ status: 400, dgiiMessage: 'Tipo de certificado no admitido' });
    });

    it('when the semilla cannot be fetched, without signing anything', async () => {
      const dgii = dgiiAnswering(
        new Response('<html>Servicio no disponible</html>', { status: 503 }),
      );
      const signer = vi.fn(signDigest);

      await expect(
        requestToken({ environment: 'testecf', fetch: dgii }, signer),
      ).rejects.toMatchObject({
        status: 503,
        dgiiMessage: '<html>Servicio no disponible</html>',
      });
      expect(signer).not.toHaveBeenCalled();
      expect(dgii).toHaveBeenCalledOnce();
    });
  });

  it.each([
    ['no token', { ...TOKEN_RESPONSE, token: '' }],
    ['an unreadable expiry', { ...TOKEN_RESPONSE, expira: 'mañana' }],
    ['not JSON', 'not json'],
  ])('refuses a token response with %s', async (_case, body) => {
    const response =
      typeof body === 'string' ? new Response(body, { status: 200 }) : jsonResponse(body);
    const dgii = dgiiAnswering(xmlResponse(SEMILLA), response);

    await expect(
      requestToken({ environment: 'testecf', fetch: dgii }, signDigest),
    ).rejects.toThrow();
  });

  it('sends nothing when the semilla cannot be signed', async () => {
    const dgii = dgiiAnswering(xmlResponse(SEMILLA));
    const failing: DigestSigner = () => Promise.reject(new Error('KMS unavailable'));

    await expect(requestToken({ environment: 'testecf', fetch: dgii }, failing)).rejects.toThrow(
      'KMS unavailable',
    );
    expect(dgii).toHaveBeenCalledOnce();
  });
});

describe('requestToken with certificate custody', () => {
  let organizationId: Awaited<ReturnType<typeof createOrganization>>;
  const dataKeys = new LocalDataKeys();
  const custody = createCertificateCustody({
    dataKeys,
    logger: pino({ level: 'silent' }),
    now: () => new Date('2026-10-22T12:00:00Z'),
  });

  beforeEach(async () => {
    organizationId = await createOrganization('101000001');
    const uploadedBy = await createUser('contadora@example.com');
    await runWithTenant(organizationId, () =>
      custody.upload({
        p12: certificate.p12,
        password: TEST_P12_PASSWORD,
        uploadedBy: userActor(uploadedBy),
      }),
    );
  });

  it('signs with the Organization’s key and records the semilla in its signing log', async () => {
    const dgii = dgiiAnswering(xmlResponse(SEMILLA), jsonResponse(TOKEN_RESPONSE));

    await runWithTenant(organizationId, () =>
      requestToken({ environment: 'testecf', fetch: dgii }, (digest) =>
        custody.sign({ organizationId, digest, documentRef: 'semilla', actor: 'system:test' }),
      ),
    );

    expect(await postedXml(dgii)).toContain(certificate.certificateDer.toString('base64'));
    const events = await runWithTenant(organizationId, () => SigningEvent.find().lean());
    expect(events).toEqual([
      expect.objectContaining({ documentRef: 'semilla', actor: 'system:test', outcome: 'signed' }),
    ]);
  });
});
