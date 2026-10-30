import { describe, expect, it } from 'vitest';
import {
  createPortalClient,
  PortalAuthError,
  PortalError,
  type PortalSoftware,
} from './portalClient';

const ROOT = '/certecf/portalcertificacion';
const SOFTWARE: PortalSoftware = {
  name: 'BillingSoft',
  version: '1',
  receptionUrl: 'https://api.example/recepcion',
  approvalUrl: 'https://api.example/aprobacion',
  provider: { rnc: '131000001' },
};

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
  exportResponse = new Response('<?xml version="1.0"?><SolicitudRegistroEmisor/>'),
}: { password?: string; postulacion?: string; exportResponse?: Response } = {}) {
  const sent: Sent[] = [];
  let signedIn = false;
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
          cookie.includes('session=ok') ? html(postulacion) : redirect(`${ROOT}/Login`),
        );
      case `${ROOT}/Postulacion/Exportar`:
        return Promise.resolve(exportResponse);
      case `${ROOT}/Postulacion/Guardar`:
        return Promise.resolve(html('<h1>Recibido</h1>'));
      default:
        return Promise.resolve(new Response('no', { status: 404 }));
    }
  };
  return { fetcher: fetcher, sent };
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

  describe('currentStep', () => {
    it.each([1, 2, 15])('reads step %i from the portal’s progress bar', async (step) => {
      const portal = fakePortal({ postulacion: flow(step) });
      const session = await clientOf(portal).signIn('131000001', 'right');
      expect(await session.currentStep()).toBe(step);
    });

    it('fails when the progress bar is not the one it knows', async () => {
      const portal = fakePortal({ postulacion: flow(3, 12) });
      const session = await clientOf(portal).signIn('131000001', 'right');
      await expect(session.currentStep()).rejects.toBeInstanceOf(PortalError);
    });

    it('fails when no step is current', async () => {
      const portal = fakePortal({ postulacion: flow(0) });
      const session = await clientOf(portal).signIn('131000001', 'right');
      await expect(session.currentStep()).rejects.toBeInstanceOf(PortalError);
    });
  });

  describe('exportApplication', () => {
    it('posts the portal’s own form with the software filled in, and returns the XML', async () => {
      const portal = fakePortal();
      const session = await clientOf(portal).signIn('131000001', 'right');
      const xml = await session.exportApplication(SOFTWARE);

      expect(xml).toContain('<SolicitudRegistroEmisor/>');
      const post = portal.sent.find(({ path }) => path.endsWith('/Postulacion/Exportar'))!;
      const form = post.body as FormData;
      expect(form.get('PostulacionID')).toBe('77');
      expect(form.get('Contribuyente.RazonSocial')).toBe('ACME SRL');
      expect(form.get('Software.TipoDesarrollo')).toBe('0');
      expect(form.get('Software.NombreSoftware')).toBe('BillingSoft');
      expect(form.get('Software.VersionSoftware')).toBe('1');
      expect(form.get('Software.UrlRecepcion')).toBe(SOFTWARE.receptionUrl);
      expect(form.get('Software.UrlAprobacionComercial')).toBe(SOFTWARE.approvalUrl);
      expect(form.get('Software.Proveedor.RNCProveedor')).toBe('131000001');
      expect(form.get('__RequestVerificationToken')).toBe('tok-1');
      // The disabled field is not sent, as in a browser: only its hidden twin.
      expect(form.getAll('GrupoComprobante')).toHaveLength(1);
    });

    it('reports the portal’s reason when it answers a page instead of the file', async () => {
      const portal = fakePortal({
        exportResponse: new Response('<div class="alert">Representante desactualizado</div>'),
      });
      const session = await clientOf(portal).signIn('131000001', 'right');
      await expect(session.exportApplication(SOFTWARE)).rejects.toThrow(
        'Representante desactualizado',
      );
    });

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
});
