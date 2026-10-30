import { describe, expect, it } from 'vitest';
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

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const EXCEL = new Uint8Array([0x50, 0x4b, 3, 4]);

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
  testSetResponse = () => new Response(EXCEL, { headers: { 'content-type': XLSX } }),
  consumerUploadStatus = 200,
}: {
  password?: string;
  postulacion?: string;
  exportResponse?: Response;
  postulacionStatus?: number;
  testSetResponse?: () => Response;
  consumerUploadStatus?: number;
} = {}) {
  const sent: Sent[] = [];
  let signedIn = false;
  let expired = false;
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
        signedIn = form.get('password') === password && cookie.includes('af=anti');
        return Promise.resolve(
          new Response(null, {
            status: 200,
            headers: signedIn ? { 'set-cookie': 'session=ok; path=/' } : {},
          }),
        );
      }
      case ROOT:
        return Promise.resolve(
          signedIn && cookie.includes('session=ok')
            ? html('<h1>Inicio</h1>')
            : redirect(`${ROOT}/Login?ReturnUrl=%2F`),
        );
      case `${ROOT}/Postulacion`:
        return Promise.resolve(
          cookie.includes('session=ok') && !expired
            ? new Response(postulacion, { status: postulacionStatus })
            : redirect(`${ROOT}/Login`),
        );
      case `${ROOT}/Postulacion/Exportar`:
        return Promise.resolve(exportResponse);
      case `${ROOT}/Postulacion/Guardar`:
        return Promise.resolve(html('<h1>Recibido</h1>'));
      case `${ROOT}/Postulacion/DescargarSetDatos`:
      case `${ROOT}/Postulacion/DescargarSetDatosACECF`:
        return Promise.resolve(
          cookie.includes('session=ok') && !expired ? testSetResponse() : redirect(`${ROOT}/Login`),
        );
      case `${ROOT}/Postulacion/GuardarFacturaConsumo`:
        return Promise.resolve(new Response('{}', { status: consumerUploadStatus }));
      default:
        return Promise.resolve(new Response('no', { status: 404 }));
    }
  };
  return {
    fetcher,
    sent,
    /** DGII ends the session, as it does after a while. */
    expireSession: () => {
      expired = true;
    },
  };
}

const clientOf = (portal: ReturnType<typeof fakePortal>) =>
  createPortalClient({ fetch: portal.fetcher });

describe('createPortalClient', () => {
  describe('signIn', () => {
    it('signs in with the RNC and password, sending the antiforgery token and its cookie', async () => {
      const portal = fakePortal();
      await clientOf(portal).signIn('131000001', 'right');
      const post = portal.sent.find(({ path }) => path.endsWith('/Login/SignIn'))!;
      expect(post.method).toBe('POST');
      const form = post.body as URLSearchParams;
      expect(form.get('username')).toBe('131000001');
      expect(form.get('__RequestVerificationToken')).toBe('tok-1');
    });

    it('refuses a wrong password, even though the portal answers it like an accepted one', async () => {
      await expect(clientOf(fakePortal()).signIn('131000001', 'wrong')).rejects.toBeInstanceOf(
        PortalAuthError,
      );
    });

    it('says the page changed when the login page has no antiforgery token', async () => {
      const fetcher = (() => Promise.resolve(new Response('<html></html>'))) as typeof fetch;
      await expect(createPortalClient({ fetch: fetcher }).signIn('1', 'x')).rejects.toBeInstanceOf(
        PortalError,
      );
    });
  });

  describe('status', () => {
    it.each([1, 2, 15])('reads step %i from the portal’s progress bar', async (step) => {
      const portal = fakePortal({ postulacion: flow(step) });
      const session = await clientOf(portal).signIn('131000001', 'right');
      expect(await session.status()).toEqual({ step, logs: [] });
    });

    it('reads the messages the portal logged during the step', async () => {
      const logs = `<div id="tblLogs"><table>
        <thead><tr><th>Fecha</th><th>Mensaje</th></tr></thead>
        <tbody><tr><td>30/10/2026 9:15</td><td>
          Error en estructura XML falta la etiqueta (RazonSocialProveedor) y su valor correspondiente
        </td></tr></tbody></table></div>`;
      const portal = fakePortal({ postulacion: flow(1) + logs });
      const session = await clientOf(portal).signIn('131000001', 'right');

      expect((await session.status()).logs).toEqual([
        '30/10/2026 9:15 — Error en estructura XML falta la etiqueta (RazonSocialProveedor) y su valor correspondiente',
      ]);
    });

    it('reads no messages when the portal says there are none', async () => {
      const logs = '<div id="tblLogs"><h4>No existen mensajes.</h4></div>';
      const portal = fakePortal({ postulacion: flow(1) + logs });
      const session = await clientOf(portal).signIn('131000001', 'right');

      expect((await session.status()).logs).toEqual([]);
    });

    it('fails when the progress bar is not the one it knows', async () => {
      const portal = fakePortal({ postulacion: flow(3, 12) });
      const session = await clientOf(portal).signIn('131000001', 'right');
      await expect(session.status()).rejects.toBeInstanceOf(PortalError);
    });

    it('fails when no step is current', async () => {
      const portal = fakePortal({ postulacion: flow(0) });
      const session = await clientOf(portal).signIn('131000001', 'right');
      await expect(session.status()).rejects.toBeInstanceOf(PortalError);
    });

    it('says the portal is unavailable when it fails on its side', async () => {
      const portal = fakePortal({ postulacionStatus: 503 });
      const session = await clientOf(portal).signIn('131000001', 'right');
      await expect(session.status()).rejects.toBeInstanceOf(PortalUnavailableError);
    });
  });

  describe('when the portal ends the session', () => {
    it('says it is unavailable, not that the password is wrong', async () => {
      const portal = fakePortal();
      const session = await clientOf(portal).signIn('131000001', 'right');
      portal.expireSession();

      await expect(session.status()).rejects.toBeInstanceOf(PortalUnavailableError);
    });
  });

  describe('when the portal cannot be reached', () => {
    it('says it is unavailable, so the attempt can be repeated later', async () => {
      const fetcher = (() => Promise.reject(new TypeError('fetch failed'))) as typeof fetch;
      await expect(createPortalClient({ fetch: fetcher }).signIn('1', 'x')).rejects.toBeInstanceOf(
        PortalUnavailableError,
      );
    });
  });

  describe('exportApplication', () => {
    it('posts the portal’s own form with the software filled in, and returns the XML', async () => {
      const portal = fakePortal();
      const session = await clientOf(portal).signIn('131000001', 'right');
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
      const session = await clientOf(portal).signIn('131000001', 'right');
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
        const session = await clientOf(portal).signIn('131000001', 'right');
        const error = await session.exportApplication(SOFTWARE).catch((err: unknown) => err);

        expect(error).toBeInstanceOf(PortalExportError);
        expect((error as Error).message).toContain(missing);
      },
    );

    it('fails when the page has no form to generate the file', async () => {
      const portal = fakePortal({ postulacion: flow(1) });
      const session = await clientOf(portal).signIn('131000001', 'right');
      await expect(session.exportApplication(SOFTWARE)).rejects.toBeInstanceOf(PortalError);
    });
  });

  describe('submitApplication', () => {
    it('uploads the signed XML as the form’s `xml` file, with the form’s own fields', async () => {
      const portal = fakePortal();
      const session = await clientOf(portal).signIn('131000001', 'right');
      await session.submitApplication('<signed/>');

      const post = portal.sent.find(({ path }) => path.endsWith('/Postulacion/Guardar'))!;
      const form = post.body as FormData;
      const file = form.get('xml') as File;
      expect(await file.text()).toBe('<signed/>');
      expect(form.get('__RequestVerificationToken')).toBe('tok-1');
    });

    it('fails when the page has no form to upload to', async () => {
      const portal = fakePortal({ postulacion: flow(1) });
      const session = await clientOf(portal).signIn('131000001', 'right');
      await expect(session.submitApplication('<signed/>')).rejects.toBeInstanceOf(PortalError);
    });
  });

  describe('downloadTestSet', () => {
    it.each([
      ['data', 'DescargarSetDatos'],
      ['approvals', 'DescargarSetDatosACECF'],
    ] as const)('downloads the %s set as the file the portal gives', async (set, action) => {
      const portal = fakePortal();
      const session = await clientOf(portal).signIn('131000001', 'right');

      const file = await session.downloadTestSet(set);

      expect([...file]).toEqual([...EXCEL]);
      expect(portal.sent.at(-1)).toMatchObject({
        method: 'GET',
        path: `${ROOT}/Postulacion/${action}`,
      });
    });

    it('says why the portal gave a page instead of the file', async () => {
      const portal = fakePortal({
        testSetResponse: () =>
          new Response('<div class="alert alert-danger">Debe completar el paso anterior.</div>', {
            headers: { 'content-type': 'text/html' },
          }),
      });
      const session = await clientOf(portal).signIn('131000001', 'right');

      const error = await session.downloadTestSet('data').catch((err: unknown) => err);

      expect(error).toBeInstanceOf(PortalError);
      expect((error as Error).message).toContain('Debe completar el paso anterior.');
    });

    it('fails when the portal answers an error status', async () => {
      const portal = fakePortal({ testSetResponse: () => new Response('no', { status: 400 }) });
      const session = await clientOf(portal).signIn('131000001', 'right');
      await expect(session.downloadTestSet('data')).rejects.toBeInstanceOf(PortalError);
    });

    it('treats the portal ending the session as unavailable', async () => {
      const portal = fakePortal();
      const session = await clientOf(portal).signIn('131000001', 'right');
      portal.expireSession();
      await expect(session.downloadTestSet('data')).rejects.toBeInstanceOf(PortalUnavailableError);
    });
  });

  describe('uploadConsumerInvoice', () => {
    it('uploads the signed XML as the `uploadArchivoFactura` file the portal’s page sends', async () => {
      const portal = fakePortal();
      const session = await clientOf(portal).signIn('131000001', 'right');

      await session.uploadConsumerInvoice('131000001E320000000001.xml', '<signed/>');

      const post = portal.sent.at(-1)!;
      expect(post).toMatchObject({
        method: 'POST',
        path: `${ROOT}/Postulacion/GuardarFacturaConsumo`,
      });
      const file = (post.body as FormData).get('uploadArchivoFactura') as File;
      expect(file.name).toBe('131000001E320000000001.xml');
      expect(await file.text()).toBe('<signed/>');
    });

    it('fails when the portal does not accept the invoice', async () => {
      const portal = fakePortal({ consumerUploadStatus: 400 });
      const session = await clientOf(portal).signIn('131000001', 'right');
      await expect(session.uploadConsumerInvoice('a.xml', '<signed/>')).rejects.toBeInstanceOf(
        PortalError,
      );
    });
  });
});
