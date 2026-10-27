import { describe, expect, it, vi } from 'vitest';
import { createDgiiClient } from './dgiiClient';
import { DgiiRequestError } from './http';
import type { DgiiSessions } from './sessions';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A client whose DGII answers `responses` in order, with sessions handing out numbered tokens. */
function clientAnswering(...responses: Response[]) {
  const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(responses.shift()!));
  let issued = 0;
  const sessions = {
    token: vi.fn(() => Promise.resolve(`token-${++issued}`)),
    invalidate: vi.fn(),
  } satisfies DgiiSessions;
  const client = createDgiiClient({ environment: 'testecf', sessions, fetch });
  const requests = () =>
    fetch.mock.calls.map(([url, init]) => ({
      url: url instanceof Request ? url.url : url.toString(),
      method: init?.method,
      authorization: new Headers(init?.headers).get('Authorization'),
    }));
  return { client, sessions, requests };
}

describe('createDgiiClient', () => {
  it('sends the session’s token, and replaces it once when DGII refuses it', async () => {
    const { client, sessions, requests } = clientAnswering(
      json('Token expirado', 401),
      json({ trackId: 'abc', codigo: 1, estado: 'Aceptado' }),
    );

    await client.result('abc');

    expect(requests().map((r) => r.authorization)).toEqual(['bearer token-1', 'bearer token-2']);
    expect(sessions.invalidate).toHaveBeenCalledExactlyOnceWith('token-1');
  });

  it('gives up when DGII refuses the new token too', async () => {
    const { client } = clientAnswering(json('Token expirado', 401), json('Token expirado', 401));

    await expect(client.result('abc')).rejects.toMatchObject(
      new DgiiRequestError(401, 'Token expirado'),
    );
  });

  it('posts an e-CF to Recepción as the multipart field `xml`, and returns its TrackId', async () => {
    const { client, requests } = clientAnswering(json({ trackId: 'a1b2', error: null }));

    expect(await client.submitEcf('131000001E310000000001.xml', '<ECF/>')).toBe('a1b2');
    expect(requests()[0]).toMatchObject({
      url: 'https://ecf.dgii.gov.do/testecf/recepcion/api/facturaselectronicas',
      method: 'POST',
    });
  });

  it('passes on DGII’s explanation when a submission gets no TrackId', async () => {
    const { client } = clientAnswering(
      json({ trackId: null, error: 'XML inválido', mensaje: 'Falta el tag eNCF' }, 400),
    );

    await expect(client.submitEcf('a.xml', '<ECF/>')).rejects.toMatchObject(
      new DgiiRequestError(400, 'Falta el tag eNCF: XML inválido'),
    );
  });

  it('posts an RFCE to Recepción FC and returns its verdict', async () => {
    const { client, requests } = clientAnswering(
      json({
        codigo: 4,
        estado: 'Aceptado Condicional',
        mensajes: [{ codigo: '1', valor: 'Diferencia de redondeo' }],
        encf: 'E320000000001',
        secuenciaUtilizada: true,
      }),
    );

    expect(await client.submitRfce('a.xml', '<RFCE/>')).toEqual({
      status: 'conditionally_accepted',
      messages: [{ code: '1', message: 'Diferencia de redondeo' }],
      encf: 'E320000000001',
      sequenceUsed: true,
    });
    expect(requests()[0]!.url).toBe('https://fc.dgii.gov.do/testecf/recepcionfc/api/recepcion/ecf');
  });

  it.each([
    [0, 'not_found'],
    [1, 'accepted'],
    [2, 'rejected'],
    [3, 'in_process'],
    [4, 'conditionally_accepted'],
  ] as const)('reads consulta resultado código %i as %s', async (codigo, status) => {
    const { client, requests } = clientAnswering(
      json({
        trackId: 'abc',
        codigo,
        estado: 'x',
        rnc: '131000001',
        eNCF: 'E310000000001',
        secuenciaUtilizada: false,
        fechaRecepcion: '22/10/2026 10:05:09',
        mensajes: [{ valor: 'El e-NCF ya fue utilizado', codigo: 2 }],
      }),
    );

    expect(await client.result('abc')).toEqual({
      status,
      messages: [{ code: '2', message: 'El e-NCF ya fue utilizado' }],
      encf: 'E310000000001',
      sequenceUsed: false,
      receivedAt: '22/10/2026 10:05:09',
    });
    expect(requests()[0]!.url).toBe(
      'https://ecf.dgii.gov.do/testecf/consultaresultado/api/consultas/estado?trackid=abc',
    );
  });

  it('lists an e-NCF’s TrackIds, reading DGII’s status words', async () => {
    const { client, requests } = clientAnswering(
      json([
        { trackId: 'a', estado: 'Rechazado', fechaRecepcion: '1/10/2026' },
        { trackId: 'b', estado: 'ACEPTADO CONDICIONAL', fechaRecepcion: null },
        { trackId: 'c', estado: 'En Proceso' },
      ]),
    );

    expect(await client.trackIds('131000001', 'E310000000001')).toEqual([
      { trackId: 'a', status: 'rejected', receivedAt: '1/10/2026' },
      { trackId: 'b', status: 'conditionally_accepted', receivedAt: undefined },
      { trackId: 'c', status: 'in_process', receivedAt: undefined },
    ]);
    expect(requests()[0]!.url).toBe(
      'https://ecf.dgii.gov.do/testecf/consultatrackids/api/trackids/consulta?rncemisor=131000001&encf=E310000000001',
    );
  });

  it('reads a single TrackId object as a list of one', async () => {
    const { client } = clientAnswering(json({ trackId: 'a', estado: 'Aceptado' }));

    expect(await client.trackIds('131000001', 'E310000000001')).toEqual([
      { trackId: 'a', status: 'accepted', receivedAt: undefined },
    ]);
  });

  it('looks a document’s status up by issuer and e-NCF, sending the optional fields only when given', async () => {
    const { client, requests } = clientAnswering(
      json({
        codigo: 1,
        estado: 'Aceptado',
        rncEmisor: '131000001',
        ncfElectronico: 'E310000000001',
        montoTotal: 2950.0,
        totalITBIS: 450,
        fechaEmision: '22-10-2026',
        fechaFirma: '22-10-2026 10:05:09',
        rncComprador: '101000002',
        codigoSeguridad: 'Ab3x+Z',
        idExtranjero: null,
      }),
      json({ codigo: 0, estado: 'No encontrado' }),
    );

    expect(
      await client.documentStatus({
        issuerRnc: '131000001',
        encf: 'E310000000001',
        buyerRnc: '101000002',
        securityCode: 'Ab3x+Z',
      }),
    ).toEqual({
      status: 'accepted',
      issuerRnc: '131000001',
      encf: 'E310000000001',
      total: '2950',
      totalItbis: '450',
      issuedOn: '22-10-2026',
      signedAt: '22-10-2026 10:05:09',
      buyerRnc: '101000002',
      securityCode: 'Ab3x+Z',
      foreignBuyerId: undefined,
    });
    await client.documentStatus({ issuerRnc: '131000001', encf: 'E320000000001' });

    expect(requests().map((r) => r.url)).toEqual([
      'https://ecf.dgii.gov.do/testecf/consultaestado/api/consultas/estado?rncemisor=131000001&ncfelectronico=E310000000001&rnccomprador=101000002&codigoseguridad=Ab3x%2BZ',
      'https://ecf.dgii.gov.do/testecf/consultaestado/api/consultas/estado?rncemisor=131000001&ncfelectronico=E320000000001',
    ]);
  });

  it('posts an ANECF and returns DGII’s answer verbatim, with messages as text', async () => {
    const { client, requests } = clientAnswering(
      json({
        rnc: '131000001',
        codigo: 1,
        nombre: 'Anulado',
        mensajes: ['Las secuencias fueron anuladas correctamente'],
      }),
      json({
        rnc: '131000001',
        codigo: null,
        mensajes: [{ valor: 'No fue posible anular las siguientes secuencias' }],
      }),
    );

    expect(await client.annulRanges('a.xml', '<ANECF/>')).toEqual({
      code: '1',
      name: 'Anulado',
      messages: ['Las secuencias fueron anuladas correctamente'],
    });
    expect(await client.annulRanges('a.xml', '<ANECF/>')).toEqual({
      code: undefined,
      name: undefined,
      messages: ['No fue posible anular las siguientes secuencias'],
    });
    expect(requests()[0]).toMatchObject({
      url: 'https://ecf.dgii.gov.do/testecf/anulacionrangos/api/operaciones/anularrango',
      method: 'POST',
    });
  });

  it('posts a commercial approval and reads whether DGII validated it', async () => {
    const { client, requests } = clientAnswering(
      json({ mensaje: [], estado: 'Aprobación comercial aprobada', codigo: '1' }),
      json({ mensaje: ['ok'], estado: 1, codigo: null }),
      json({ mensaje: 'Factura no encontrada para esta Aprobación comercial.', estado: '2' }),
      json({ mensaje: ['  '], estado: 'Aprobación comercial rechazada', codigo: '2' }),
    );

    expect(await client.submitApproval('a.xml', '<ACECF/>')).toEqual({
      accepted: true,
      messages: [],
    });
    expect(await client.submitApproval('a.xml', '<ACECF/>')).toEqual({
      accepted: true,
      messages: ['ok'],
    });
    expect(await client.submitApproval('a.xml', '<ACECF/>')).toEqual({
      accepted: false,
      messages: ['Factura no encontrada para esta Aprobación comercial.'],
    });
    expect(await client.submitApproval('a.xml', '<ACECF/>')).toEqual({
      accepted: false,
      messages: [],
    });
    expect(requests()[0]).toMatchObject({
      url: 'https://ecf.dgii.gov.do/testecf/aprobacioncomercial/api/aprobacioncomercial',
      method: 'POST',
      authorization: 'bearer token-1',
    });
  });

  it('reads the directory, whole or by RNC', async () => {
    const listing = {
      nombre: 'EMISOR RECEPTOR DE PRUEBA',
      rnc: '101000002 ',
      urlRecepcion: 'https://ecf.dgii.gov.do/testecf/emisorreceptor',
      urlAceptacion: 'https://ecf.dgii.gov.do/testecf/emisorreceptor',
      urlOpcional: null,
    };
    const entry = {
      rnc: '101000002',
      name: 'EMISOR RECEPTOR DE PRUEBA',
      receptionUrl: 'https://ecf.dgii.gov.do/testecf/emisorreceptor',
      approvalUrl: 'https://ecf.dgii.gov.do/testecf/emisorreceptor',
      authenticationUrl: undefined,
    };
    const { client, requests } = clientAnswering(json([listing]), json([listing]), json([]));

    expect(await client.directory()).toEqual([entry]);
    expect(await client.directoryEntry('101000002')).toEqual(entry);
    expect(await client.directoryEntry('101000009')).toBeUndefined();
    expect(requests().map((r) => r.url)).toEqual([
      'https://ecf.dgii.gov.do/testecf/consultadirectorio/api/consultas/listado',
      'https://ecf.dgii.gov.do/testecf/consultadirectorio/api/consultas/obtenerdirectorioporrnc?RNC=101000002',
      'https://ecf.dgii.gov.do/testecf/consultadirectorio/api/consultas/obtenerdirectorioporrnc?RNC=101000009',
    ]);
  });

  it('answers “not an electronic issuer” when DGII has no directory entry (404)', async () => {
    const { client } = clientAnswering(json('No encontrado', 404));

    expect(await client.directoryEntry('101000009')).toBeUndefined();
  });

  it.each([
    ['an unknown status code', json({ trackId: 'a', codigo: 7 })],
    ['no status at all', json({ trackId: 'a' })],
    ['an HTML page', new Response('<html>Mantenimiento</html>')],
  ])('refuses a result with %s', async (_case, response) => {
    const { client } = clientAnswering(response);

    await expect(client.result('a')).rejects.toThrow('unexpected shape');
  });
});
