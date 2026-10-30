import { PORTAL_STEP_COUNT } from '@billingsoft/shared';
import * as cheerio from 'cheerio';
import { REQUEST_TIMEOUT_MS } from '../dgii/http';

/**
 * DGII's certification portal (https://ecf.dgii.gov.do/certecf/portalcertificacion), which an
 * Organization signs in to with its RNC and the password it created from the Oficina Virtual's
 * message. It is a server-rendered ASP.NET site, not an API: every page carries an antiforgery
 * token, a session cookie keeps the sign-in, and each step is a form BillingSoft reads and posts
 * back as the browser would (BILLINGSOFT_ARCHITECTURE.md §3.5).
 */

const PORTAL_ORIGIN = 'https://ecf.dgii.gov.do';
const PORTAL_ROOT = '/certecf/portalcertificacion';

/** The portal refused the sign-in: the RNC or the password is wrong. */
export class PortalAuthError extends Error {}

/** The portal answered something BillingSoft cannot act on (a page that changed, a step it refused). */
export class PortalError extends Error {}

/** What the portal's application form asks about the software (step 1). */
export interface PortalSoftware {
  name: string;
  version: string;
  receptionUrl: string;
  approvalUrl: string;
  provider: { rnc: string };
}

/** One signed-in session; everything an Organization's automation does in the portal goes through it. */
export interface PortalSession {
  /** The step (1 to 15) the portal's progress bar shows as the current one. */
  currentStep(): Promise<number>;
  /** Step 1: DGII's application XML ("Generar archivo"), filled in with `software`. */
  exportApplication(software: PortalSoftware): Promise<string>;
  /** Step 1: uploads the application, signed. */
  submitApplication(signedXml: string): Promise<void>;
}

export interface PortalClient {
  signIn(rnc: string, password: string): Promise<PortalSession>;
}

/** The form fields a browser would send: disabled ones are not, a select sends its selected option. */
function formFields($: cheerio.CheerioAPI, formSelector: string) {
  const fields: [string, string][] = [];
  $(formSelector)
    .find('input, select, textarea')
    .each((_, element) => {
      const field = $(element);
      const name = field.attr('name');
      if (!name || field.is('[disabled]') || field.attr('type') === 'file') return;
      const value = field.is('select')
        ? (field.find('option[selected]').attr('value') ??
          field.find('option').first().attr('value'))
        : field.is('textarea')
          ? field.text()
          : field.attr('value');
      fields.push([name, value ?? '']);
    });
  return fields;
}

const FORMS = {
  export: 'form[action$="/Postulacion/Exportar"]',
  upload: 'form[action$="/Postulacion/Guardar"]',
} as const;

/** The portal's `Set-Cookie`s, kept as a browser would between requests. */
class CookieJar {
  private readonly cookies = new Map<string, string>();

  remember(response: Response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const separator = pair!.indexOf('=');
      this.cookies.set(pair!.slice(0, separator).trim(), pair!.slice(separator + 1));
    }
  }

  header() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }
}

export function createPortalClient({ fetch: fetcher = fetch }: { fetch?: typeof fetch } = {}) {
  async function signIn(rnc: string, password: string): Promise<PortalSession> {
    const jar = new CookieJar();

    /** A request to the portal, following its redirects: the final response and where it ended. */
    async function request(path: string, init: RequestInit = {}) {
      let url = new URL(path, PORTAL_ORIGIN);
      let current = init;
      for (let hops = 0; hops < 5; hops++) {
        const response = await fetcher(url, {
          ...current,
          redirect: 'manual',
          headers: { ...current.headers, cookie: jar.header() },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        jar.remember(response);
        const location = response.headers.get('location');
        if (response.status < 300 || response.status >= 400 || !location) {
          return { response, url };
        }
        url = new URL(location, url);
        current = {};
      }
      throw new PortalError('El portal de la DGII redirigió demasiadas veces.');
    }

    async function page(path: string) {
      const { response, url } = await request(path);
      if (url.pathname.startsWith(`${PORTAL_ROOT}/Login`)) {
        throw new PortalAuthError('La DGII cerró la sesión.');
      }
      if (!response.ok) throw new PortalError(`El portal de la DGII respondió ${response.status}.`);
      return cheerio.load(await response.text());
    }

    const antiforgery = ($: cheerio.CheerioAPI) => {
      const token = $('input[name="__RequestVerificationToken"]').first().attr('value');
      if (!token) throw new PortalError('La página del portal no tiene el formulario esperado.');
      return token;
    };

    const login = cheerio.load(await (await request(`${PORTAL_ROOT}/Login`)).response.text());
    await request(`${PORTAL_ROOT}/Login/SignIn`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        username: rnc,
        password,
        __RequestVerificationToken: antiforgery(login),
      }),
    });
    // The portal answers a refused sign-in like an accepted one; the home page says which it was.
    try {
      await page(PORTAL_ROOT);
    } catch (err) {
      if (err instanceof PortalAuthError) {
        throw new PortalAuthError('La DGII no aceptó el RNC o la contraseña del portal.');
      }
      throw err;
    }

    return {
      async currentStep() {
        const $ = await page(`${PORTAL_ROOT}/Postulacion`);
        const steps = $('#flujo .step');
        const index = steps.index(steps.filter('.step-active'));
        if (steps.length !== PORTAL_STEP_COUNT || index < 0) {
          throw new PortalError(
            'El portal de la DGII no muestra el paso actual de la postulación.',
          );
        }
        return index + 1;
      },

      async exportApplication(software) {
        const $ = await page(`${PORTAL_ROOT}/Postulacion`);
        if ($(FORMS.export).length === 0)
          throw new PortalError('El portal no ofrece generar la postulación.');
        const overrides = new Map<string, string>([
          ['Software.TipoDesarrollo', '0'], // EXTERNO: acquired from a provider
          ['Software.NombreSoftware', software.name],
          ['Software.VersionSoftware', software.version],
          ['Software.UrlRecepcion', software.receptionUrl],
          ['Software.UrlAprobacionComercial', software.approvalUrl],
          ['Software.Proveedor.RNCProveedor', software.provider.rnc],
        ]);
        const body = new FormData();
        for (const [name, value] of formFields($, FORMS.export)) {
          body.append(name, overrides.get(name) ?? value);
        }
        const { response } = await request(`${PORTAL_ROOT}/Postulacion/Exportar`, {
          method: 'POST',
          body,
        });
        const text = await response.text();
        if (!response.ok || !text.trimStart().startsWith('<?xml')) {
          const reason = cheerio.load(text)('.alert, .text-danger').first().text().trim();
          throw new PortalError(
            `El portal no generó el archivo de la postulación${reason ? `: ${reason}` : '.'}`,
          );
        }
        return text;
      },

      async submitApplication(signedXml) {
        const $ = await page(`${PORTAL_ROOT}/Postulacion`);
        if ($(FORMS.upload).length === 0)
          throw new PortalError('El portal no acepta la postulación firmada.');
        const body = new FormData();
        for (const [name, value] of formFields($, FORMS.upload)) body.append(name, value);
        body.append('xml', new Blob([signedXml], { type: 'text/xml' }), 'postulacion-firmada.xml');
        const { response } = await request(`${PORTAL_ROOT}/Postulacion/Guardar`, {
          method: 'POST',
          body,
        });
        if (!response.ok)
          throw new PortalError(`El portal rechazó la postulación (${response.status}).`);
      },
    };
  }

  return { signIn } satisfies PortalClient;
}
