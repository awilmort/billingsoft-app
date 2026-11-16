import { describe, expect, it } from 'vitest';
import { SWORN_DECLARATION_XML } from '../../../test/sworn-declaration';
import {
  createPortalClient,
  PortalAuthError,
  PortalError,
  PortalExportError,
  PortalUnavailableError,
  type PortalSoftware,
} from './portalClient';

const ROOT = '/certecf/portalcertificacion';
const SOFTWARE: PortalSoftware = {
  name: 'BillingSoft',
  version: '1',
  receptionHost: 'recepcion.example.com',
  approvalHost: 'aprobacion.example.com',
};

/** The application XML as the portal generates it from what it was sent. */
const exportedXml = (software = SOFTWARE) =>
  `\uFEFF<?xml version="1.0"?><SolicitudRegistroEmisor><NombreSoftware>${software.name}</NombreSoftware>` +
  `<UrlRecepcion>https://${software.receptionHost}/fe/recepcion/api/ecf</UrlRecepcion>` +
  `<UrlAprobacionComercial>https://${software.approvalHost}/fe/aprobacioncomercial/api/ecf</UrlAprobacionComercial></SolicitudRegistroEmisor>`;

const token = '<input name="__RequestVerificationToken" type="hidden" value="tok-1" />';
const loginPage = `<form action="${ROOT}/Login/SignIn" method="post">${token}</form>`;

/** The portal's progress bar, with the `current`-th (1-based) step active. */
const flow = (current: number, steps = 15) =>
  `<div id="flujo">${Array.from(
    { length: steps },
    (_, index) =>
      `<div class="step${index + 1 === current ? ' step-active' : ''}">${index + 1}</div>`,
  ).join('')}</div>`;

const exportForm = `
  <form action="${ROOT}/Postulacion/Exportar" method="post" enctype="multipart/form-data">
    <input type="hidden" name="PostulacionID" value="77" />
    <input disabled name="GrupoComprobante" value="31,32" />
    <input type="hidden" name="GrupoComprobante" value="31,32" />
    <input name="Contribuyente.RazonSocial" value="ACME SRL" />
    <select name="Software.TipoDesarrollo"><option selected value="1">PROPIO</option><option value="0">EXTERNO</option></select>
    <input name="Software.NombreSoftware" value="" />
    <input name="Software.VersionSoftware" value="" />
    <input name="Software.UrlRecepcion" value="" />
    <input name="Software.UrlAprobacionComercial" value="" />
    <input name="Software.Proveedor.RNCProveedor" value="" />
    <input name="Software.Proveedor.RazonSocialProveedor" value="" />
    <input name="Software.Proveedor.NombreComercialProveedor" value="" />
    ${token}
  </form>`;
const uploadForm = `
  <form action="${ROOT}/Postulacion/Guardar" method="post" enctype="multipart/form-data">
    <input type="hidden" name="nuevaPostulacion" />
    <input type="file" name="xml" />
    ${token}
  </form>`;

const printedForm = `
  <form enctype="multipart/form-data" action="${ROOT}/Postulacion/CargarRepresentacionesImpresas" method="post">
    <input name="ECF_31" type="file" accept="application/pdf" required />
    <input name="ECF_32 Mayor_o_Igual_250mil" type="file" accept="application/pdf" required />
    <input name="ECF_32 Menor_250mil" type="file" accept="application/pdf" required />
    ${token}
  </form>`;

const declarationForms = `
  <form enctype="multipart/form-data" action="${ROOT}/Postulacion/ExportarDeclaracionJurada" method="post">
    <input type="hidden" name="PostulacionId" value="77" />
    <input type="hidden" name="DetalleGeneral" value="detalle" />
    ${token}
  </form>
  <form id="frmGuardarDeclaracionJurada" enctype="multipart/form-data" action="${ROOT}/Postulacion/GuardarDeclaracionJurada" method="post">
    <input type="file" name="xml" />
    ${token}
  </form>`;

/** Step 7's form, as the portal serves it (fields and names as probed; the sidebar's forms are outside `main`). */
const urlsForm = `
  <main><form action="${ROOT}/Postulacion/ConfirmarUrlPruebasComunicacion" method="post">
    <input type="hidden" name="tiposUrl[0]" value="3" />
    <input type="hidden" name="TipoRegistro" value="1" />
    <input name="urlAutenticacion" type="text" value="" />
    <input type="hidden" name="tiposUrl[1]" value="1" />
    <input name="urlRecepcion" type="text" value="viejo.example.com" />
    <input type="hidden" name="tiposUrl[2]" value="2" />
    <input name="UrlAprobacionComercial" type="text" value="viejo.example.com" />
    ${token}
  </form></main>`;

/** Step 10's forms: starting the test, and updating the URLs (which is not what is asked). */
const receptionTestForms = `
  <main><form action="${ROOT}/Postulacion/IniciarEnvioPruebasAprobaciones" method="post">${token}</form>
  <form action="${ROOT}/Postulacion/ActualizarUrlsAprobacionesComerciales" method="post">
    <input name="[0].Url" value="x.example.com" />${token}
  </form></main>`;

/** The sworn declaration as the portal generates it (with the byte order mark it may start with). */
const declarationXml = `\uFEFF${SWORN_DECLARATION_XML}`;

/** The first bytes of any .xlsx: it is a zip. */
const XLSX_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);

/** A body that fails while it is read, as undici does with a response HTTP does not allow. */
const brokenBody = () =>
  new ReadableStream({
    start: (controller) => controller.error(new TypeError('terminated')),
  });

interface Sent {
  method: string;
  path: string;
  cookie: string;
  body?: RequestInit['body'];
}

/** DGII's portal as far as the client uses it: sign-in by cookie, one Postulación page. */
function fakePortal({
  password = 'right',
  postulacion = flow(1) + exportForm + uploadForm,
  exportResponse = new Response(exportedXml()),
  postulacionStatus = 200,
  postulacionBroken = false,
  consumerUploadStatus = 200,
  printedUploadStatus = 200,
  declarationExport = () => new Response(declarationXml),
  declarationUploadStatus = 200,
  testSet = new Response(XLSX_BYTES),
  formAnswer = '<h1>Recibido</h1>',
}: {
  password?: string;
  postulacion?: string;
  exportResponse?: Response;
  postulacionStatus?: number;
  /** The page's body fails half way, as when DGII's connection drops. */
  postulacionBroken?: boolean;
  consumerUploadStatus?: number;
  printedUploadStatus?: number;
  /** What the portal answers to "Generar Archivo" of the sworn declaration. */
  declarationExport?: () => Response;
  declarationUploadStatus?: number;
  testSet?: Response;
  /** The page the portal answers to the forms of steps 7 to 12 with. */
  formAnswer?: string;
} = {}) {
  const sent: Sent[] = [];
  /** The session cookie the portal honors: each sign-in gets a new one. */
  let validSession: string | undefined;
  let signIns = 0;
  let expired = false;
  const signedInAs = (cookie: string) =>
    validSession !== undefined && cookie.includes(`session=${validSession}`);
  const holdsSession = (cookie: string) => !expired && signedInAs(cookie);
  const html = (body: string) => new Response(body, { headers: { 'content-type': 'text/html' } });
  const fetcher = (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input);
    const cookie = new Headers(init.headers).get('cookie') ?? '';
    sent.push({ method: init.method ?? 'GET', path: url.pathname, cookie, body: init.body });
    const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });
    switch (url.pathname) {
      case `${ROOT}/Login`:
        return Promise.resolve(
          new Response(loginPage, { headers: { 'set-cookie': 'af=anti; path=/' } }),
        );
      case `${ROOT}/Login/SignIn`: {
        const form = init.body as URLSearchParams;
        const accepted = form.get('password') === password && cookie.includes('af=anti');
        if (accepted) validSession = `ok${++signIns}`;
        return Promise.resolve(
          new Response(null, {
            status: 200,
            headers: accepted ? { 'set-cookie': `session=${validSession}; path=/` } : {},
          }),
        );
      }
      case ROOT:
        return Promise.resolve(
          signedInAs(cookie) ? html('<h1>Inicio</h1>') : redirect(`${ROOT}/Login?ReturnUrl=%2F`),
        );
      case `${ROOT}/Postulacion`:
        return Promise.resolve(
          holdsSession(cookie)
            ? new Response(postulacionBroken ? brokenBody() : postulacion, {
                status: postulacionStatus,
              })
            : redirect(`${ROOT}/Login`),
        );
      case `${ROOT}/Postulacion/Exportar`:
        return Promise.resolve(exportResponse);
      case `${ROOT}/Postulacion/Guardar`:
        return Promise.resolve(html('<h1>Recibido</h1>'));
      case `${ROOT}/Postulacion/GuardarFacturaConsumo`:
      case `${ROOT}/Postulacion/GuardarFacturaConsumoSimulacion`:
        return Promise.resolve(
          holdsSession(cookie)
            ? new Response('{}', { status: consumerUploadStatus })
            : redirect(`${ROOT}/Login`),
        );
      case `${ROOT}/Postulacion/CargarRepresentacionesImpresas`:
        return Promise.resolve(
          holdsSession(cookie)
            ? new Response('<h1>Recibido</h1>', { status: printedUploadStatus })
            : redirect(`${ROOT}/Login`),
        );
      case `${ROOT}/Postulacion/ExportarDeclaracionJurada`:
        return Promise.resolve(declarationExport());
      case `${ROOT}/Postulacion/GuardarDeclaracionJurada`:
        return Promise.resolve(
          holdsSession(cookie)
            ? new Response('<h1>Recibido</h1>', { status: declarationUploadStatus })
            : redirect(`${ROOT}/Login`),
        );
      case `${ROOT}/Postulacion/ConfirmarUrlPruebasComunicacion`:
      case `${ROOT}/Postulacion/IniciarEnvioPruebasAprobaciones`:
        return Promise.resolve(holdsSession(cookie) ? html(formAnswer) : redirect(`${ROOT}/Login`));
      case `${ROOT}/Postulacion/DescargarSetDatos`:
      case `${ROOT}/Postulacion/DescargarSetDatosACECF`:
        return Promise.resolve(holdsSession(cookie) ? testSet.clone() : redirect(`${ROOT}/Login`));
      default:
        return Promise.resolve(new Response('no', { status: 404 }));
    }
  };
  return {
    fetcher,
    sent,
    /** DGII ends the session, as it does after a while; signing in again gets a new one. */
    endSession: () => {
      validSession = undefined;
    },
    /** DGII sends its pages back to the login even after a new sign-in. */
    expireSession: () => {
      expired = true;
    },
    signIns: () => signIns,
  };
}

const clientOf = (portal: ReturnType<typeof fakePortal>) =>
  createPortalClient({ fetch: portal.fetcher });

describe('createPortalClient', () => {
  describe('sessionFor', () => {
    it('signs in with the RNC and password, sending the antiforgery token and its cookie', async () => {
      const portal = fakePortal();
      await clientOf(portal).sessionFor('131000001', 'right');
      const post = portal.sent.find(({ path }) => path.endsWith('/Login/SignIn'))!;
      expect(post.method).toBe('POST');
      const form = post.body as URLSearchParams;
      expect(form.get('username')).toBe('131000001');
      expect(form.get('__RequestVerificationToken')).toBe('tok-1');
    });

    it('refuses a wrong password, even though the portal answers it like an accepted one', async () => {
      await expect(clientOf(fakePortal()).sessionFor('131000001', 'wrong')).rejects.toBeInstanceOf(
        PortalAuthError,
      );
    });

    it('says the page changed when the login page has no antiforgery token', async () => {
      const fetcher = (() => Promise.resolve(new Response('<html></html>'))) as typeof fetch;
      await expect(
        createPortalClient({ fetch: fetcher }).sessionFor('1', 'x'),
      ).rejects.toBeInstanceOf(PortalError);
    });
  });

  describe('status', () => {
    it.each([1, 2, 15])('reads step %i from the portal’s progress bar', async (step) => {
      const portal = fakePortal({ postulacion: flow(step) });
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      expect(await session.status()).toEqual({ step, logs: [] });
    });

    it('reads the messages the portal logged during the step', async () => {
      const logs = `<div id="tblLogs"><table>
        <thead><tr><th>Fecha</th><th>Mensaje</th></tr></thead>
        <tbody><tr><td>30/10/2026 9:15</td><td>
          Error en estructura XML falta la etiqueta (RazonSocialProveedor) y su valor correspondiente
        </td></tr></tbody></table></div>`;
      const portal = fakePortal({ postulacion: flow(1) + logs });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      expect((await session.status()).logs).toEqual([
        '30/10/2026 9:15 — Error en estructura XML falta la etiqueta (RazonSocialProveedor) y su valor correspondiente',
      ]);
    });

    it('reads no messages when the portal says there are none', async () => {
      const logs = '<div id="tblLogs"><h4>No existen mensajes.</h4></div>';
      const portal = fakePortal({ postulacion: flow(1) + logs });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      expect((await session.status()).logs).toEqual([]);
    });

    it('fails when the progress bar is not the one it knows', async () => {
      const portal = fakePortal({ postulacion: flow(3, 12) });
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      await expect(session.status()).rejects.toBeInstanceOf(PortalError);
    });

    it('fails when no step is current', async () => {
      const portal = fakePortal({ postulacion: flow(0) });
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      await expect(session.status()).rejects.toBeInstanceOf(PortalError);
    });

    it('says the portal is unavailable when its answer is cut off half way', async () => {
      const portal = fakePortal({ postulacionBroken: true });
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      await expect(session.status()).rejects.toBeInstanceOf(PortalUnavailableError);
    });

    it('says the portal is unavailable when it fails on its side', async () => {
      const portal = fakePortal({ postulacionStatus: 503 });
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      await expect(session.status()).rejects.toBeInstanceOf(PortalUnavailableError);
    });
  });

  describe('keeping the session', () => {
    it('signs in once for the same RNC and password, like a browser tab left open', async () => {
      const portal = fakePortal();
      const client = clientOf(portal);

      const first = await client.sessionFor('131000001', 'right');
      const second = await client.sessionFor('131000001', 'right');
      await second.status();

      expect(second).toBe(first);
      expect(portal.signIns()).toBe(1);
    });

    it('signs in again when the password is not the one the session was opened with', async () => {
      const portal = fakePortal();
      const client = clientOf(portal);
      await client.sessionFor('131000001', 'right');

      await expect(client.sessionFor('131000001', 'changed')).rejects.toBeInstanceOf(
        PortalAuthError,
      );
    });

    it('keeps a session for each RNC', async () => {
      const portal = fakePortal();
      const client = clientOf(portal);

      const first = await client.sessionFor('131000001', 'right');
      const other = await client.sessionFor('131000002', 'right');

      expect(other).not.toBe(first);
      expect(portal.signIns()).toBe(2);
    });

    it('does not keep a sign-in the portal refused', async () => {
      const portal = fakePortal();
      const client = clientOf(portal);
      await expect(client.sessionFor('131000001', 'wrong')).rejects.toBeInstanceOf(PortalAuthError);

      await expect(client.sessionFor('131000001', 'wrong')).rejects.toBeInstanceOf(PortalAuthError);
    });

    it('signs in again by itself when the portal ended the session, and goes on', async () => {
      const portal = fakePortal({ postulacion: flow(2) });
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      portal.endSession();

      expect(await session.status()).toEqual({ step: 2, logs: [] });
      expect(portal.signIns()).toBe(2);
      await session.status();
      expect(portal.signIns()).toBe(2);
    });

    it('repeats an upload the portal sent back to the login page', async () => {
      const portal = fakePortal();
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      portal.endSession();

      await session.uploadConsumerInvoice('tests', 'E320000000013.xml', '<ECF/>');

      const uploads = portal.sent.filter(({ path }) => path.endsWith('/GuardarFacturaConsumo'));
      expect(uploads).toHaveLength(2);
      expect((uploads[1]!.body as FormData).get('uploadArchivoFactura')).toBeInstanceOf(File);
    });
  });

  describe('when the portal ends the session and will not start another', () => {
    it('says it is unavailable, not that the password is wrong', async () => {
      const portal = fakePortal();
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      portal.expireSession();

      await expect(session.status()).rejects.toBeInstanceOf(PortalUnavailableError);
    });
  });

  describe('when the portal cannot be reached', () => {
    it('keeps which request failed and why, for the logs', async () => {
      const failure = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      const fetcher = (() => Promise.reject(failure)) as typeof fetch;

      const error = await createPortalClient({ fetch: fetcher })
        .sessionFor('1', 'x')
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(PortalUnavailableError);
      const request = (error as Error).cause as Error;
      expect(request.message).toBe(`GET ${ROOT}/Login`);
      expect(request.cause).toBe(failure);
    });

    it('says it is unavailable, so the attempt can be repeated later', async () => {
      const fetcher = (() => Promise.reject(new TypeError('fetch failed'))) as typeof fetch;
      await expect(
        createPortalClient({ fetch: fetcher }).sessionFor('1', 'x'),
      ).rejects.toBeInstanceOf(PortalUnavailableError);
    });
  });

  describe('exportApplication', () => {
    it('posts the portal’s own form with the software filled in, and returns the XML', async () => {
      const portal = fakePortal();
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      const xml = await session.exportApplication(SOFTWARE);

      expect(xml.startsWith('<?xml')).toBe(true);
      const post = portal.sent.find(({ path }) => path.endsWith('/Postulacion/Exportar'))!;
      const form = post.body as FormData;
      expect(form.get('PostulacionID')).toBe('77');
      expect(form.get('Contribuyente.RazonSocial')).toBe('ACME SRL');
      expect(form.get('Software.TipoDesarrollo')).toBe('1');
      expect(form.get('Software.NombreSoftware')).toBe('BillingSoft');
      expect(form.get('Software.VersionSoftware')).toBe('1');
      expect(form.get('Software.UrlRecepcion')).toBe('recepcion.example.com');
      expect(form.get('Software.UrlAprobacionComercial')).toBe('aprobacion.example.com');
      // The software is the Organization's own: no provider is named.
      expect(form.get('Software.Proveedor.RNCProveedor')).toBe('');
      expect(form.get('__RequestVerificationToken')).toBe('tok-1');
      // The disabled field is not sent, as in a browser: only its hidden twin.
      expect(form.getAll('GrupoComprobante')).toHaveLength(1);
    });

    it('reports the errors the portal shows when it answers a page instead of the file', async () => {
      const portal = fakePortal({
        exportResponse: new Response(`
          <div class="alert alert-info">Etapa en la que podrá visualizar su registro previo</div>
          <div hidden><div class="alert alert-danger">Plantilla oculta</div></div>
          <div class="alert alert-danger">Representante desactualizado</div>`),
      });
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      const error = await session.exportApplication(SOFTWARE).catch((err: unknown) => err);

      expect(error).toBeInstanceOf(PortalError);
      expect((error as Error).message).toBe(
        'El portal no generó el archivo de la postulación: Representante desactualizado',
      );
    });

    it.each([
      ['the software’s name', { ...SOFTWARE, name: '' }, '«BillingSoft»'],
      [
        'a service’s host',
        { ...SOFTWARE, receptionHost: 'otro.example' },
        '«recepcion.example.com»',
      ],
    ])(
      'refuses a file that lost %s, before it can be uploaded',
      async (_case, generated, missing) => {
        const portal = fakePortal({ exportResponse: new Response(exportedXml(generated)) });
        const session = await clientOf(portal).sessionFor('131000001', 'right');
        const error = await session.exportApplication(SOFTWARE).catch((err: unknown) => err);

        expect(error).toBeInstanceOf(PortalExportError);
        expect((error as Error).message).toContain(missing);
      },
    );

    it('fails when the page has no form to generate the file', async () => {
      const portal = fakePortal({ postulacion: flow(1) });
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      await expect(session.exportApplication(SOFTWARE)).rejects.toBeInstanceOf(PortalError);
    });
  });

  describe('submitApplication', () => {
    it('uploads the signed XML as the form’s `xml` file, with the form’s own fields', async () => {
      const portal = fakePortal();
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      await session.submitApplication('<signed/>');

      const post = portal.sent.find(({ path }) => path.endsWith('/Postulacion/Guardar'))!;
      const form = post.body as FormData;
      const file = form.get('xml') as File;
      expect(await file.text()).toBe('<signed/>');
      expect(form.get('__RequestVerificationToken')).toBe('tok-1');
    });

    it('fails when the page has no form to upload to', async () => {
      const portal = fakePortal({ postulacion: flow(1) });
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      await expect(session.submitApplication('<signed/>')).rejects.toBeInstanceOf(PortalError);
    });
  });

  describe('downloadTestSet', () => {
    it.each([
      ['data', 'DescargarSetDatos'],
      ['approvals', 'DescargarSetDatosACECF'],
    ] as const)('downloads the %s set the portal made out for the account', async (set, action) => {
      const portal = fakePortal();
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      expect([...(await session.downloadTestSet(set))]).toEqual([...XLSX_BYTES]);

      const request = portal.sent.find(({ path }) => path.endsWith(`/Postulacion/${action}`))!;
      expect(request.method).toBe('GET');
      expect(request.cookie).toContain('session=');
    });

    it('says why the portal gave none when it answers a page instead of the file', async () => {
      const portal = fakePortal({
        testSet: new Response('<div class="alert alert-danger">El set no está disponible.</div>'),
      });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await expect(session.downloadTestSet('data')).rejects.toThrow(
        'El portal no entregó el set de pruebas (200): El set no está disponible.',
      );
    });

    it('says the portal is unavailable when the file is cut off half way', async () => {
      const portal = fakePortal({ testSet: new Response(brokenBody()) });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await expect(session.downloadTestSet('data')).rejects.toBeInstanceOf(PortalUnavailableError);
    });

    it('fails with the status when the portal refuses', async () => {
      const portal = fakePortal({ testSet: new Response('no', { status: 404 }) });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await expect(session.downloadTestSet('data')).rejects.toBeInstanceOf(PortalError);
    });

    it('signs in again when the portal ended the session meanwhile', async () => {
      const portal = fakePortal();
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      portal.endSession();

      expect(await session.downloadTestSet('data')).toHaveLength(XLSX_BYTES.length);
      expect(portal.signIns()).toBe(2);
    });
  });

  describe('uploadConsumerInvoice', () => {
    it('uploads the signed XML as the `uploadArchivoFactura` file the portal’s page sends', async () => {
      const portal = fakePortal();
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await session.uploadConsumerInvoice('tests', '131000001E320000000001.xml', '<signed/>');

      const post = portal.sent.at(-1)!;
      expect(post).toMatchObject({
        method: 'POST',
        path: `${ROOT}/Postulacion/GuardarFacturaConsumo`,
      });
      const file = (post.body as FormData).get('uploadArchivoFactura') as File;
      expect(file.name).toBe('131000001E320000000001.xml');
      expect(await file.text()).toBe('<signed/>');
    });

    it('uploads a simulation invoice as the `uploadArchivoFacturaSimulacion` file of its own route', async () => {
      const portal = fakePortal();
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await session.uploadConsumerInvoice('simulation', '131000001E320000000021.xml', '<signed/>');

      const post = portal.sent.at(-1)!;
      expect(post).toMatchObject({
        method: 'POST',
        path: `${ROOT}/Postulacion/GuardarFacturaConsumoSimulacion`,
      });
      const form = post.body as FormData;
      expect(form.get('uploadArchivoFactura')).toBeNull();
      const file = form.get('uploadArchivoFacturaSimulacion') as File;
      expect(file.name).toBe('131000001E320000000021.xml');
      expect(await file.text()).toBe('<signed/>');
    });

    it('treats the portal ending the session as unavailable', async () => {
      const portal = fakePortal();
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      portal.expireSession();
      await expect(
        session.uploadConsumerInvoice('tests', 'a.xml', '<signed/>'),
      ).rejects.toBeInstanceOf(PortalUnavailableError);
    });

    it('fails when the portal does not accept the invoice', async () => {
      const portal = fakePortal({ consumerUploadStatus: 400 });
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      await expect(
        session.uploadConsumerInvoice('tests', 'a.xml', '<signed/>'),
      ).rejects.toBeInstanceOf(PortalError);
    });
  });
  describe('exportDeclaration', () => {
    const portalAtStep13 = (options: Parameters<typeof fakePortal>[0] = {}) =>
      fakePortal({ postulacion: flow(13) + declarationForms, ...options });

    it('posts the portal’s own form, with its fields, and returns the XML', async () => {
      const portal = portalAtStep13();
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      const xml = await session.exportDeclaration();

      expect(xml).toBe(declarationXml.slice(1));
      const post = portal.sent.find(({ path }) => path.endsWith('/ExportarDeclaracionJurada'))!;
      expect(post.method).toBe('POST');
      const form = post.body as FormData;
      expect(form.get('PostulacionId')).toBe('77');
      expect(form.get('DetalleGeneral')).toBe('detalle');
      expect(form.get('__RequestVerificationToken')).toBe('tok-1');
    });

    it('reports the errors the portal shows when it answers a page instead of the file', async () => {
      const portal = portalAtStep13({
        declarationExport: () =>
          new Response('<div class="alert alert-danger">Representante desactualizado</div>'),
      });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      const error = await session.exportDeclaration().catch((err: unknown) => err);

      expect(error).toBeInstanceOf(PortalError);
      expect((error as Error).message).toBe(
        'El portal no generó el archivo de la declaración jurada: Representante desactualizado',
      );
    });

    it('fails when the portal does not offer the form (it is not at that step)', async () => {
      const portal = fakePortal({ postulacion: flow(12) });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await expect(session.exportDeclaration()).rejects.toBeInstanceOf(PortalError);
      expect(portal.sent.some(({ path }) => path.endsWith('/ExportarDeclaracionJurada'))).toBe(
        false,
      );
    });
  });

  describe('submitDeclaration', () => {
    const portalAtStep13 = (options: Parameters<typeof fakePortal>[0] = {}) =>
      fakePortal({ postulacion: flow(13) + declarationForms, ...options });

    it('uploads the signed XML as the form’s `xml` file, with the form’s own fields', async () => {
      const portal = portalAtStep13();
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await session.submitDeclaration('<signed/>');

      const post = portal.sent.find(({ path }) => path.endsWith('/GuardarDeclaracionJurada'))!;
      expect(post.method).toBe('POST');
      const form = post.body as FormData;
      const file = form.get('xml') as File;
      expect(file.name).toBe('declaracion-jurada-firmada.xml');
      expect(await file.text()).toBe('<signed/>');
      expect(form.get('__RequestVerificationToken')).toBe('tok-1');
    });

    it('fails when the portal does not offer the form (it is not at that step)', async () => {
      const portal = fakePortal({ postulacion: flow(12) });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await expect(session.submitDeclaration('<signed/>')).rejects.toBeInstanceOf(PortalError);
    });

    it('signs in again when the portal ended the session, and posts once', async () => {
      const portal = portalAtStep13();
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      portal.endSession();

      await session.submitDeclaration('<signed/>');

      expect(portal.signIns()).toBe(2);
      expect(
        portal.sent.filter(({ path }) => path.endsWith('/GuardarDeclaracionJurada')),
      ).toHaveLength(1);
    });

    it('fails when the portal does not accept the file', async () => {
      const portal = portalAtStep13({ declarationUploadStatus: 400 });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await expect(session.submitDeclaration('<signed/>')).rejects.toBeInstanceOf(PortalError);
    });
  });

  describe('uploadPrintedRepresentations', () => {
    const PRINTS = [
      { id: '31', fileName: '131000001E310000000001.pdf', pdf: new Uint8Array([0x25, 0x50, 1]) },
      {
        id: '32_large',
        fileName: '131000001E320000000002.pdf',
        pdf: new Uint8Array([0x25, 0x50, 2]),
      },
      {
        id: '32_summary',
        fileName: '131000001E320000000003.pdf',
        pdf: new Uint8Array([0x25, 0x50, 3]),
      },
    ] as const;
    const portalAtStep5 = (options: Parameters<typeof fakePortal>[0] = {}) =>
      fakePortal({ postulacion: flow(5) + printedForm, ...options });

    it('posts the portal’s own form with one PDF per kind under the name the portal gives it', async () => {
      const portal = portalAtStep5();
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await session.uploadPrintedRepresentations([...PRINTS]);

      const post = portal.sent.at(-1)!;
      expect(post).toMatchObject({
        method: 'POST',
        path: `${ROOT}/Postulacion/CargarRepresentacionesImpresas`,
      });
      const form = post.body as FormData;
      expect(form.get('__RequestVerificationToken')).toBe('tok-1');
      const names = [
        ['ECF_31', PRINTS[0]],
        ['ECF_32 Mayor_o_Igual_250mil', PRINTS[1]],
        ['ECF_32 Menor_250mil', PRINTS[2]],
      ] as const;
      for (const [field, print] of names) {
        const file = form.get(field) as File;
        expect(file.name).toBe(print.fileName);
        expect(file.type).toBe('application/pdf');
        expect(new Uint8Array(await file.arrayBuffer())).toEqual(print.pdf);
      }
    });

    it('names the other kinds ECF_ and their type', async () => {
      const form = `<form action="${ROOT}/Postulacion/CargarRepresentacionesImpresas">${token}</form>`;
      const portal = fakePortal({ postulacion: flow(5) + form });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await session.uploadPrintedRepresentations(
        (['33', '34', '41', '43', '44', '45', '46', '47'] as const).map((id) => ({
          id,
          fileName: `${id}.pdf`,
          pdf: new Uint8Array([1]),
        })),
      );

      const sent = (portal.sent.at(-1)!.body as FormData).keys();
      expect([...sent].filter((name) => name.startsWith('ECF_'))).toEqual(
        ['33', '34', '41', '43', '44', '45', '46', '47'].map((type) => `ECF_${type}`),
      );
    });

    it('fails when the portal does not offer the form (it is not at that step)', async () => {
      const portal = fakePortal({ postulacion: flow(4) });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await expect(session.uploadPrintedRepresentations([...PRINTS])).rejects.toBeInstanceOf(
        PortalError,
      );
      expect(portal.sent.some(({ path }) => path.endsWith('/CargarRepresentacionesImpresas'))).toBe(
        false,
      );
    });

    it('signs in again when the portal ended the session, and posts once', async () => {
      const portal = portalAtStep5();
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      portal.endSession();

      await session.uploadPrintedRepresentations([...PRINTS]);

      expect(portal.signIns()).toBe(2);
      const posts = portal.sent.filter(({ path }) =>
        path.endsWith('/CargarRepresentacionesImpresas'),
      );
      expect(posts).toHaveLength(1);
    });

    it('treats the portal ending the session for good as unavailable', async () => {
      const portal = portalAtStep5();
      const session = await clientOf(portal).sessionFor('131000001', 'right');
      portal.expireSession();

      await expect(session.uploadPrintedRepresentations([...PRINTS])).rejects.toBeInstanceOf(
        PortalUnavailableError,
      );
    });

    it('fails when the portal does not accept the files', async () => {
      const portal = portalAtStep5({ printedUploadStatus: 400 });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await expect(session.uploadPrintedRepresentations([...PRINTS])).rejects.toBeInstanceOf(
        PortalError,
      );
    });
  });

  describe('confirmUrls', () => {
    it('posts the form with the portal’s own fields and BillingSoft’s hosts', async () => {
      const portal = fakePortal({ postulacion: flow(7) + urlsForm });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await session.confirmUrls(SOFTWARE);

      const post = portal.sent.find(({ path }) =>
        path.endsWith('/ConfirmarUrlPruebasComunicacion'),
      )!;
      expect(post.method).toBe('POST');
      const form = new URLSearchParams(post.body as URLSearchParams);
      expect(Object.fromEntries(form)).toEqual({
        'tiposUrl[0]': '3',
        TipoRegistro: '1',
        urlAutenticacion: '',
        'tiposUrl[1]': '1',
        urlRecepcion: 'recepcion.example.com',
        'tiposUrl[2]': '2',
        UrlAprobacionComercial: 'aprobacion.example.com',
        __RequestVerificationToken: 'tok-1',
      });
    });

    it('fails, saying what the page offers, when it has no such form (another step)', async () => {
      const portal = fakePortal({ postulacion: flow(9) + receptionTestForms });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      const error = await session.confirmUrls(SOFTWARE).catch((err: unknown) => err);

      expect(error).toBeInstanceOf(PortalError);
      expect(String((error as Error).cause)).toContain('IniciarEnvioPruebasAprobaciones');
    });

    it('fails with the portal’s words when it gives the form back with errors', async () => {
      const portal = fakePortal({
        postulacion: flow(7) + urlsForm,
        formAnswer:
          '<div class="alert alert-danger">La URL del servicio de recepción no responde.</div>',
      });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await expect(session.confirmUrls(SOFTWARE)).rejects.toThrow(
        'La URL del servicio de recepción no responde.',
      );
    });
  });

  describe('startReceptionTest', () => {
    it('posts the test’s form, and not the one that updates the URLs', async () => {
      const portal = fakePortal({ postulacion: flow(10) + receptionTestForms });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await session.startReceptionTest();

      const posts = portal.sent.filter(
        ({ method }) => method === 'POST' && !method.includes('SignIn'),
      );
      const started = posts.filter(({ path }) => path.endsWith('/IniciarEnvioPruebasAprobaciones'));
      expect(started).toHaveLength(1);
      expect(posts.some(({ path }) => path.includes('ActualizarUrls'))).toBe(false);
      expect(
        new URLSearchParams(started[0]!.body as URLSearchParams).get('__RequestVerificationToken'),
      ).toBe('tok-1');
    });

    it('fails when the portal does not offer the test (it is not at that step)', async () => {
      const portal = fakePortal({ postulacion: flow(9) });
      const session = await clientOf(portal).sessionFor('131000001', 'right');

      await expect(session.startReceptionTest()).rejects.toBeInstanceOf(PortalError);
    });
  });
});
