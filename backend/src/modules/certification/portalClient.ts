import {
  PORTAL_STEP_COUNT,
  type CertificationSet,
  type SimulationRequirementId,
} from '@billingsoft/shared';
import * as cheerio from 'cheerio/slim';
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

/** The application file the portal generated lacks something BillingSoft sent for it. */
export class PortalExportError extends PortalError {}

/**
 * The portal could not be reached, timed out, failed on its side or ended the session: trying
 * again later may work.
 */
export class PortalUnavailableError extends Error {}

/**
 * What the portal's application form asks about the software (step 1). The software is declared
 * as the Organization's own (PROPIO), so no provider is named: until BillingSoft is a DGII-certified
 * provider of e-CF services, its customers certify as issuers with their own software. The portal
 * puts `https://` before each service's host and its path after, so only the hosts are asked.
 */
export interface PortalSoftware {
  name: string;
  version: string;
  receptionHost: string;
  approvalHost: string;
}

/** Where the Organization's application stands in the portal. */
export interface PortalStatus {
  /** The step (1 to 15) the portal's progress bar shows as the current one. */
  step: number;
  /**
   * The messages the portal logged during the current step, as it shows them ("Logs registrados
   * durante esta etapa"): where DGII says why it refused a file.
   */
  logs: string[];
}

/** The printed representation of the latest document the simulation has of a kind, as a PDF. */
export interface PrintedFile {
  id: SimulationRequirementId;
  fileName: string;
  pdf: Uint8Array;
}

/** One signed-in session; everything an Organization's automation does in the portal goes through it. */
export interface PortalSession {
  status(): Promise<PortalStatus>;
  /** Step 1: DGII's application XML ("Generar archivo"), filled in with `software`. */
  exportApplication(software: PortalSoftware): Promise<string>;
  /** Step 1: uploads the application, signed. */
  submitApplication(signedXml: string): Promise<void>;
  /**
   * Steps 2 and 3: the Excel with the tests DGII made out for the Organization ("Descargar set de
   * pruebas"). Every account's set is its own: the e-NCFs DGII accepts are the ones in it.
   */
  downloadTestSet(set: CertificationSet): Promise<Uint8Array>;
  /**
   * Steps 2 (`tests`) and 4 (`simulation`): uploads the full e-CF of a consumer invoice under
   * DOP 250,000, signed, once DGII accepted its summary.
   */
  uploadConsumerInvoice(
    step: ConsumerInvoiceStep,
    fileName: string,
    signedXml: string,
  ): Promise<void>;
  /**
   * Step 5: uploads the printed representations (PDF) of the simulation's e-CFs, all at once: the
   * portal asks for one of each kind in a single form.
   */
  uploadPrintedRepresentations(files: PrintedFile[]): Promise<void>;
  /** Step 13: DGII's sworn declaration XML ("Generar Archivo"). */
  exportDeclaration(): Promise<string>;
  /** Step 13: uploads the sworn declaration, signed. */
  submitDeclaration(signedXml: string): Promise<void>;
  /**
   * Steps 7 (the test services) and 12 (the production services): confirms the URLs of the
   * Organization's reception and commercial approval services, which are `software`'s hosts.
   */
  confirmUrls(software: PortalSoftware): Promise<void>;
  /**
   * Steps 8 (the reception of e-CFs) and 10 (the reception of commercial approvals): asks DGII to
   * start sending its test documents to the Organization's services.
   */
  startReceptionTest(): Promise<void>;
}

export interface PortalClient {
  /**
   * The Organization's session in the portal: the one kept from before, or a new sign-in. Like a
   * browser tab left open, it stays signed in, and signs in again by itself if the portal ends it.
   */
  sessionFor(rnc: string, password: string): Promise<PortalSession>;
}

/**
 * A response body, read. The connection can drop (or DGII answer something HTTP does not allow)
 * after the headers came, which is the portal being unavailable like any failed request.
 */
async function bodyOf<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (cause) {
    throw new PortalUnavailableError('La respuesta del portal de la DGII se interrumpió.', {
      cause,
    });
  }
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

/** What the portal's buttons to download the tests of steps 2 (data) and 3 (approvals) call. */
const TEST_SET_DOWNLOAD: Record<CertificationSet, string> = {
  data: `${PORTAL_ROOT}/Postulacion/DescargarSetDatos`,
  approvals: `${PORTAL_ROOT}/Postulacion/DescargarSetDatosACECF`,
};

export type ConsumerInvoiceStep = 'tests' | 'simulation';

/** What the portal's buttons for the consumer invoices of steps 2 and 4 call, and the field each reads. */
const CONSUMER_INVOICE_UPLOADS: Record<ConsumerInvoiceStep, { path: string; field: string }> = {
  tests: {
    path: `${PORTAL_ROOT}/Postulacion/GuardarFacturaConsumo`,
    field: 'uploadArchivoFactura',
  },
  simulation: {
    path: `${PORTAL_ROOT}/Postulacion/GuardarFacturaConsumoSimulacion`,
    field: 'uploadArchivoFacturaSimulacion',
  },
};

/** What the portal's form for the printed representations of step 5 posts to. */
const PRINTED_UPLOAD = `${PORTAL_ROOT}/Postulacion/CargarRepresentacionesImpresas`;

/** The file each kind has in that form: `ECF_` + the type, the two consumer invoices told apart. */
const printedField = (id: SimulationRequirementId) =>
  id === '32_large'
    ? 'ECF_32 Mayor_o_Igual_250mil'
    : id === '32_summary'
      ? 'ECF_32 Menor_250mil'
      : `ECF_${id}`;

const FORMS = {
  export: 'form[action$="/Postulacion/Exportar"]',
  upload: 'form[action$="/Postulacion/Guardar"]',
  exportDeclaration: 'form[action$="/Postulacion/ExportarDeclaracionJurada"]',
  uploadDeclaration: 'form[action$="/Postulacion/GuardarDeclaracionJurada"]',
  printed: `form[action$="${PRINTED_UPLOAD.slice(PORTAL_ROOT.length)}"]`,
} as const;

/** The forms the portal's step page offers to start DGII's tests of the Organization's services. */
const RECEPTION_TEST_FORM = 'form[action*="/Postulacion/IniciarEnvioPruebas"]';

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * The errors a page of the portal shows: its error alerts and validation messages. The portal's
 * pages also carry information alerts, and error alerts kept hidden until its scripts need them;
 * neither is an error shown.
 */
function visibleErrors($: cheerio.CheerioAPI) {
  return $('.alert-danger, .validation-summary-errors, .field-validation-error')
    .filter((_, element) => $(element).closest('[hidden], .d-none').length === 0)
    .toArray()
    .map((element) => collapse($(element).text()))
    .filter(Boolean)
    .join(' ');
}

/**
 * What a page offers: the actions of its forms and the names of their fields, never their values.
 * It goes with the error of a page that lacks what was expected, for whoever looks into why.
 */
function offeredBy($: cheerio.CheerioAPI) {
  return $('main form')
    .toArray()
    .map((form) => {
      const fields = $(form)
        .find('input, select, textarea')
        .toArray()
        .map((field) => $(field).attr('name'))
        .filter((name) => name && name !== '__RequestVerificationToken');
      return `${$(form).attr('action') ?? '(no action)'} [${fields.join(', ')}]`;
    })
    .join('; ');
}

const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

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

  clear() {
    this.cookies.clear();
  }
}

export function createPortalClient({ fetch: fetcher = fetch }: { fetch?: typeof fetch } = {}) {
  async function signIn(rnc: string, password: string): Promise<PortalSession> {
    const jar = new CookieJar();

    /** One HTTP exchange; a network failure or timeout is the portal being unavailable. */
    async function exchange(url: URL, init: RequestInit) {
      try {
        return await fetcher(url, {
          ...init,
          redirect: 'manual',
          headers: { ...init.headers, cookie: jar.header() },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (cause) {
        // The message is for the Organization; what failed (which request, a timeout or a refused
        // connection) is for whoever looks into the logs.
        throw new PortalUnavailableError('No se pudo conectar con el portal de la DGII.', {
          cause: new Error(`${init.method ?? 'GET'} ${url.pathname}`, { cause }),
        });
      }
    }

    /** A request to the portal, following its redirects: the final response and where it ended. */
    async function request(path: string, init: RequestInit = {}) {
      let url = new URL(path, PORTAL_ORIGIN);
      let current = init;
      for (let hops = 0; hops < 5; hops++) {
        const response = await exchange(url, current);
        jar.remember(response);
        if (response.status >= 500) {
          throw new PortalUnavailableError(
            `El portal de la DGII no está respondiendo (error ${response.status}).`,
          );
        }
        const location = response.headers.get('location');
        if (response.status < 300 || response.status >= 400 || !location) {
          return { response, url };
        }
        url = new URL(location, url);
        current = {};
      }
      throw new PortalError('El portal de la DGII redirigió demasiadas veces.');
    }

    const sentToLogin = ({ url }: { url: URL }) => url.pathname.startsWith(`${PORTAL_ROOT}/Login`);

    const antiforgery = ($: cheerio.CheerioAPI) => {
      const token = $('input[name="__RequestVerificationToken"]').first().attr('value');
      if (!token) throw new PortalError('La página del portal no tiene el formulario esperado.');
      return token;
    };

    async function authenticate() {
      jar.clear();
      const loginPage = (await request(`${PORTAL_ROOT}/Login`)).response;
      const login = cheerio.load(await bodyOf(() => loginPage.text()));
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
      const home = await request(PORTAL_ROOT);
      if (sentToLogin(home)) {
        throw new PortalAuthError('La DGII no aceptó el RNC o la contraseña del portal.');
      }
      if (!home.response.ok) {
        throw new PortalError(`El portal de la DGII respondió ${home.response.status}.`);
      }
    }

    /**
     * A request that needs the session. Being sent to the login page means the portal ended the
     * session: it is opened again and the request repeated, once.
     */
    async function signedIn(path: string, init: RequestInit = {}) {
      let result = await request(path, init);
      if (sentToLogin(result)) {
        await authenticate();
        result = await request(path, init);
        if (sentToLogin(result)) {
          throw new PortalUnavailableError('El portal de la DGII cerró la sesión.');
        }
      }
      return result;
    }

    async function page(path: string) {
      const { response } = await signedIn(path);
      if (!response.ok) throw new PortalError(`El portal de la DGII respondió ${response.status}.`);
      return cheerio.load(await bodyOf(() => response.text()));
    }

    /**
     * What the portal answered to a form: a page that shows errors (it validated what was sent and
     * gave the form back) is not an acceptance, and says why.
     */
    async function requireAccepted(response: Response, what: string) {
      if (!response.ok) throw new PortalError(`El portal rechazó ${what} (${response.status}).`);
      const reason = visibleErrors(cheerio.load(await bodyOf(() => response.text())));
      if (reason) throw new PortalError(`El portal no aceptó ${what}: ${reason}`);
    }

    await authenticate();

    return {
      async status() {
        const $ = await page(`${PORTAL_ROOT}/Postulacion`);
        const steps = $('#flujo .step');
        const index = steps.index(steps.filter('.step-active'));
        if (steps.length !== PORTAL_STEP_COUNT || index < 0) {
          throw new PortalError(
            'El portal de la DGII no muestra el paso actual de la postulación.',
          );
        }
        const logs = $('#tblLogs tr')
          .toArray()
          .map((row) =>
            $(row)
              .find('td')
              .toArray()
              .map((cell) => collapse($(cell).text()))
              .filter(Boolean)
              .join(' — '),
          )
          .filter(Boolean);
        return { step: index + 1, logs };
      },

      async exportApplication(software) {
        const $ = await page(`${PORTAL_ROOT}/Postulacion`);
        if ($(FORMS.export).length === 0) {
          throw new PortalError('El portal no ofrece generar la postulación.');
        }
        const overrides = new Map<string, string>([
          ['Software.TipoDesarrollo', '1'], // PROPIO
          ['Software.NombreSoftware', software.name],
          ['Software.VersionSoftware', software.version],
          ['Software.UrlRecepcion', software.receptionHost],
          ['Software.UrlAprobacionComercial', software.approvalHost],
        ]);
        const body = new FormData();
        for (const [name, value] of formFields($, FORMS.export)) {
          body.append(name, overrides.get(name) ?? value);
        }
        const { response } = await request(`${PORTAL_ROOT}/Postulacion/Exportar`, {
          method: 'POST',
          body,
        });
        const text = (await bodyOf(() => response.text())).replace(/^\uFEFF/, '').trimStart();
        if (!response.ok || !text.startsWith('<?xml')) {
          const reason = visibleErrors(cheerio.load(text));
          throw new PortalError(
            `El portal no generó el archivo de la postulación${reason ? `: ${reason}` : '.'}`,
          );
        }
        // The portal builds the file from what it was sent: one that lost a value would be refused
        // by DGII after the upload, so it is caught here. The hosts are checked as part of the URL
        // the portal composes around them.
        const missing = [
          `>${escapeXml(software.name)}<`,
          software.receptionHost,
          software.approvalHost,
        ].find((value) => !text.includes(value));
        if (missing !== undefined) {
          throw new PortalExportError(
            `El archivo que generó el portal no incluye «${missing.replace(/^>|<$/g, '')}».`,
          );
        }
        return text;
      },

      async submitApplication(signedXml) {
        const $ = await page(`${PORTAL_ROOT}/Postulacion`);
        if ($(FORMS.upload).length === 0) {
          throw new PortalError('El portal no acepta la postulación firmada.');
        }
        const body = new FormData();
        for (const [name, value] of formFields($, FORMS.upload)) body.append(name, value);
        body.append('xml', new Blob([signedXml], { type: 'text/xml' }), 'postulacion-firmada.xml');
        const { response } = await request(`${PORTAL_ROOT}/Postulacion/Guardar`, {
          method: 'POST',
          body,
        });
        if (!response.ok) {
          throw new PortalError(`El portal rechazó la postulación (${response.status}).`);
        }
      },

      async downloadTestSet(set) {
        const { response } = await signedIn(TEST_SET_DOWNLOAD[set]);
        const bytes = new Uint8Array(await bodyOf(() => response.arrayBuffer()));
        // An .xlsx is a zip; anything else is a page of the portal saying why it gave none.
        const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
        if (!response.ok || !isZip) {
          const reason = visibleErrors(cheerio.load(new TextDecoder().decode(bytes)));
          throw new PortalError(
            `El portal no entregó el set de pruebas (${response.status})${reason ? `: ${reason}` : '.'}`,
          );
        }
        return bytes;
      },

      async uploadConsumerInvoice(step, fileName, signedXml) {
        const { path, field } = CONSUMER_INVOICE_UPLOADS[step];
        const body = new FormData();
        body.append(field, new Blob([signedXml], { type: 'text/xml' }), fileName);
        const { response } = await signedIn(path, { method: 'POST', body });
        if (!response.ok) {
          throw new PortalError(
            `El portal no aceptó la factura de consumo ${fileName} (${response.status}).`,
          );
        }
      },

      async uploadPrintedRepresentations(files) {
        const $ = await page(`${PORTAL_ROOT}/Postulacion`);
        if ($(FORMS.printed).length === 0) {
          throw new PortalError('El portal no ofrece enviar las representaciones impresas.');
        }
        const body = new FormData();
        for (const [name, value] of formFields($, FORMS.printed)) body.append(name, value);
        for (const { id, fileName, pdf } of files) {
          body.append(printedField(id), new Blob([pdf], { type: 'application/pdf' }), fileName);
        }
        const { response } = await signedIn(PRINTED_UPLOAD, { method: 'POST', body });
        if (!response.ok) {
          throw new PortalError(
            `El portal no aceptó las representaciones impresas (${response.status}).`,
          );
        }
      },

      async exportDeclaration() {
        const $ = await page(`${PORTAL_ROOT}/Postulacion`);
        if ($(FORMS.exportDeclaration).length === 0) {
          throw new PortalError('El portal no ofrece generar la declaración jurada.');
        }
        const body = new FormData();
        for (const [name, value] of formFields($, FORMS.exportDeclaration)) {
          body.append(name, value);
        }
        const { response } = await request(`${PORTAL_ROOT}/Postulacion/ExportarDeclaracionJurada`, {
          method: 'POST',
          body,
        });
        const text = (await bodyOf(() => response.text())).replace(/^\uFEFF/, '').trimStart();
        if (!response.ok || !text.startsWith('<?xml')) {
          const reason = visibleErrors(cheerio.load(text));
          throw new PortalError(
            `El portal no generó el archivo de la declaración jurada${reason ? `: ${reason}` : '.'}`,
          );
        }
        return text;
      },

      async submitDeclaration(signedXml) {
        const $ = await page(`${PORTAL_ROOT}/Postulacion`);
        if ($(FORMS.uploadDeclaration).length === 0) {
          throw new PortalError('El portal no acepta la declaración jurada firmada.');
        }
        const body = new FormData();
        for (const [name, value] of formFields($, FORMS.uploadDeclaration)) {
          body.append(name, value);
        }
        body.append(
          'xml',
          new Blob([signedXml], { type: 'text/xml' }),
          'declaracion-jurada-firmada.xml',
        );
        const { response } = await request(`${PORTAL_ROOT}/Postulacion/GuardarDeclaracionJurada`, {
          method: 'POST',
          body,
        });
        if (!response.ok) {
          throw new PortalError(`El portal rechazó la declaración jurada (${response.status}).`);
        }
      },

      async confirmUrls(software) {
        const $ = await page(`${PORTAL_ROOT}/Postulacion`);
        // The step's page is the same form at the test and the production steps: the one that asks
        // for the reception and approval services' URLs.
        const form = $('main form')
          .filter(
            (_, element) =>
              $(element).find('[name="urlRecepcion"]').length > 0 &&
              $(element).find('[name="UrlAprobacionComercial"]').length > 0,
          )
          .first();
        const action = form.attr('action');
        if (!action) {
          throw new PortalError('El portal no ofrece confirmar las URLs de los servicios.', {
            cause: new Error(`The page offers: ${offeredBy($)}`),
          });
        }
        const overrides = new Map<string, string>([
          ['urlRecepcion', software.receptionHost],
          ['UrlAprobacionComercial', software.approvalHost],
        ]);
        const body = new URLSearchParams();
        for (const [name, value] of formFields($, `form[action="${action}"]`)) {
          body.append(name, overrides.get(name) ?? value);
        }
        const { response } = await request(action, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body,
        });
        await requireAccepted(response, 'las URLs de los servicios');
      },

      async startReceptionTest() {
        const $ = await page(`${PORTAL_ROOT}/Postulacion`);
        const action = $(RECEPTION_TEST_FORM).first().attr('action');
        if (!action) {
          throw new PortalError('El portal no ofrece iniciar el envío de las pruebas.', {
            cause: new Error(`The page offers: ${offeredBy($)}`),
          });
        }
        const body = new URLSearchParams(formFields($, `form[action="${action}"]`));
        const { response } = await request(action, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body,
        });
        await requireAccepted(response, 'el inicio de las pruebas');
      },
    };
  }

  /** The sessions kept, by RNC: with the password they were opened with, to tell when it changed. */
  const sessions = new Map<string, { password: string; session: PortalSession }>();

  async function sessionFor(rnc: string, password: string): Promise<PortalSession> {
    const kept = sessions.get(rnc);
    if (kept?.password === password) return kept.session;
    const session = await signIn(rnc, password);
    sessions.set(rnc, { password, session });
    return session;
  }

  return { sessionFor } satisfies PortalClient;
}
