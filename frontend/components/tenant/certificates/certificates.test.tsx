/** @vitest-environment jsdom */
import type {
  ActiveCertificate,
  CertificateListResponse,
  SigningEventListResponse,
} from '@billingsoft/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi, type StubResponse } from '@/test/api-stub';
import { renderAsTenantPage } from '@/test/render';
import { CertificateNotice } from './certificate-notice';
import { CertificateView } from './certificate-view';

const pathname = vi.hoisted(() => ({ current: '/' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => pathname.current,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  pathname.current = '/';
});

const ACTIVE: ActiveCertificate = {
  id: '0123456789abcdef01234567',
  holder: 'Ana Pérez',
  issuer: 'DigiFirma CA',
  fingerprint: 'ffff0000',
  validFrom: '2026-01-01T00:00:00.000Z',
  validTo: '2027-12-31T23:59:59.000Z',
  uploadedAt: '2026-10-22T14:00:00.000Z',
  uploadedBy: 'Ana',
  state: 'valid',
};

const NO_CERTIFICATE: CertificateListResponse = { active: null, superseded: [] };
const EMPTY_LOG: SigningEventListResponse = { events: [], page: 1, pageSize: 25, total: 0 };

const routes = (
  certificates: CertificateListResponse | (() => StubResponse),
  extra: Record<string, StubResponse | (() => StubResponse)> = {},
) =>
  stubApi({
    '/api/certificates':
      typeof certificates === 'function' ? certificates : { status: 200, body: certificates },
    '/api/certificates/signing-events?page=1': { status: 200, body: EMPTY_LOG },
    ...extra,
  });

const chooseFile = (bytes: Uint8Array<ArrayBuffer>) =>
  fireEvent.change(screen.getByLabelText('Archivo del certificado (.p12 o .pfx)'), {
    target: { files: [new File([bytes], 'certificado.p12', { type: 'application/x-pkcs12' })] },
  });

const typePassword = (value: string) =>
  fireEvent.change(screen.getByLabelText('Contraseña del certificado'), { target: { value } });

describe('CertificateView', () => {
  it('says when there is no certificate, and uploads the chosen file with its password', async () => {
    let uploaded = false;
    const fetchMock = routes(
      () => ({ status: 200, body: uploaded ? { active: ACTIVE, superseded: [] } : NO_CERTIFICATE }),
      {
        'POST /api/certificates': () => {
          uploaded = true;
          return { status: 201, body: { certificate: ACTIVE } };
        },
      },
    );
    renderAsTenantPage(<CertificateView />);

    expect(await screen.findByText(/La organización no tiene un certificado\./)).toBeDefined();
    chooseFile(Uint8Array.from([0x30, 0x82, 0x00, 0xff]));
    typePassword('clave del certificado');
    fireEvent.click(screen.getByRole('button', { name: 'Cargar certificado' }));

    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Certificado cargado.');
    const index = requestsMade(fetchMock).indexOf('POST /api/certificates');
    expect(sentBody(fetchMock, index)).toEqual({
      p12: Buffer.from([0x30, 0x82, 0x00, 0xff]).toString('base64'),
      password: 'clave del certificado',
    });
    expect(await screen.findByRole('heading', { name: 'Certificado activo' })).toBeDefined();
    expect(screen.getByText('Vigente')).toBeDefined();
    expect(screen.getByLabelText('Contraseña del certificado')).toHaveProperty('value', '');
  });

  it("shows the API's refusal next to the field it concerns", async () => {
    routes(NO_CERTIFICATE, {
      'POST /api/certificates': {
        status: 400,
        body: {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Revise los datos ingresados.',
            fields: { password: 'La contraseña del certificado no es correcta.' },
          },
        },
      },
    });
    renderAsTenantPage(<CertificateView />);

    await screen.findByText(/La organización no tiene un certificado\./);
    chooseFile(Uint8Array.from([1, 2, 3]));
    typePassword('otra');
    fireEvent.click(screen.getByRole('button', { name: 'Cargar certificado' }));

    expect(await screen.findByText('La contraseña del certificado no es correcta.')).toBeDefined();
    expect(screen.getByLabelText('Contraseña del certificado').getAttribute('aria-invalid')).toBe(
      'true',
    );
  });

  it('shows the active certificate’s details', async () => {
    routes({ active: ACTIVE, superseded: [] });
    renderAsTenantPage(<CertificateView />);

    const card = within(
      (await screen.findByRole('heading', { name: 'Certificado activo' })).closest('section')!,
    );
    expect(card.getByText('Ana Pérez')).toBeDefined();
    expect(card.getByText('DigiFirma CA')).toBeDefined();
    expect(card.getByText('ffff0000')).toBeDefined();
    expect(card.queryByText('Número de serie')).toBeNull();
    expect(card.getByText(/por Ana$/)).toBeDefined();
    expect(card.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['expiring', 'Vence pronto', 'status', /^Vence el .*2027\. Cargue el certificado renovado/],
    ['expired', 'Vencido', 'alert', /^Venció el .*2027\. No se pueden firmar comprobantes/],
    // 2026-01-01 00:00 UTC is still 31 December 2025 in Dominican time.
    ['not_yet_valid', 'Aún no vigente', 'alert', /^Será válido a partir del 31 dic 2025;/],
  ] as const)('warns about a certificate that is %s', async (state, badge, role, notice) => {
    routes({ active: { ...ACTIVE, state }, superseded: [] });
    renderAsTenantPage(<CertificateView />);

    expect(await screen.findByText(badge)).toBeDefined();
    expect(screen.getByRole(role).textContent).toMatch(notice);
  });

  it('replaces the active certificate only once the user confirms', async () => {
    const fetchMock = routes(
      { active: ACTIVE, superseded: [] },
      { 'POST /api/certificates': { status: 201, body: { certificate: ACTIVE } } },
    );
    renderAsTenantPage(<CertificateView />);

    expect(await screen.findByRole('heading', { name: 'Reemplazar certificado' })).toBeDefined();
    chooseFile(Uint8Array.from([1]));
    typePassword('clave');
    const replace = screen.getByRole('button', { name: 'Reemplazar certificado' });
    expect(replace).toHaveProperty('disabled', true);

    fireEvent.click(
      screen.getByLabelText('Entiendo que el certificado actual dejará de poder firmar.'),
    );
    expect(replace).toHaveProperty('disabled', false);
    fireEvent.click(replace);

    await screen.findByText('Certificado cargado.');
    expect(requestsMade(fetchMock)).toContain('POST /api/certificates');
  });

  it('lists the certificates the active one replaced', async () => {
    routes({
      active: ACTIVE,
      superseded: [
        {
          ...ACTIVE,
          id: '0123456789abcdef01234568',
          fingerprint: '01d5e7ab',
          supersededAt: '2026-10-22T14:00:00.000Z',
        },
      ],
    });
    renderAsTenantPage(<CertificateView />);

    const section = within(
      (await screen.findByRole('heading', { name: 'Certificados anteriores' })).closest('section')!,
    );
    expect(section.getByText('01d5e7ab')).toBeDefined();
    expect(section.getByText('Reemplazado')).toBeDefined();
  });

  it('shows the signing log, naming who or what asked, a page at a time', async () => {
    const log = (page: number): SigningEventListResponse => ({
      events:
        page === 1
          ? [
              {
                id: 'e1',
                at: '2026-10-22T14:05:00.000Z',
                documentRef: 'E310000000001',
                actor: { kind: 'user', name: 'Ana' },
                outcome: 'signed',
              },
              {
                id: 'e2',
                at: '2026-10-22T14:00:00.000Z',
                documentRef: 'semilla',
                actor: { kind: 'system', name: 'dgii-session' },
                outcome: 'certificate_expired',
              },
            ]
          : [
              {
                id: 'e3',
                at: '2026-10-21T10:00:00.000Z',
                documentRef: 'E320000000001',
                actor: { kind: 'apiClient', name: 'abc123' },
                outcome: 'failed',
              },
            ],
      page,
      pageSize: 2,
      total: 3,
    });
    const fetchMock = routes(
      { active: ACTIVE, superseded: [] },
      {
        '/api/certificates/signing-events?page=1': { status: 200, body: log(1) },
        '/api/certificates/signing-events?page=2': { status: 200, body: log(2) },
      },
    );
    renderAsTenantPage(<CertificateView />);

    const table = within(await screen.findByRole('table'));
    const rows = table.getAllByRole('row').slice(1);
    expect(
      rows.map((row) =>
        within(row)
          .getAllByRole('cell')
          .slice(1)
          .map((c) => c.textContent),
      ),
    ).toEqual([
      ['E310000000001', 'Ana', 'Firmado'],
      ['Autenticación con la DGII', 'Sistema (dgii-session)', 'Certificado vencido'],
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));

    expect(await screen.findByText('Integración abc123')).toBeDefined();
    expect(screen.getByText('Falló')).toBeDefined();
    expect(screen.getByText('Página 2 de 2')).toBeDefined();
    expect(requestsMade(fetchMock)).toContain('GET /api/certificates/signing-events?page=2');
  });

  it('says when nothing has been signed yet', async () => {
    routes(NO_CERTIFICATE);
    renderAsTenantPage(<CertificateView />);

    expect(await screen.findByText('Todavía no se ha pedido ninguna firma.')).toBeDefined();
  });
});

describe('CertificateNotice', () => {
  it('warns, with a link to the certificate page, when there is no certificate', async () => {
    routes(NO_CERTIFICATE);
    renderAsTenantPage(<CertificateNotice />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('La organización no tiene un certificado digital');
    expect(within(alert).getByRole('link', { name: 'Ir a Certificado' }).getAttribute('href')).toBe(
      '/certificado',
    );
  });

  it.each([
    ['expiring', 'status', /^El certificado digital vence el .*2027\./],
    ['expired', 'alert', /^El certificado digital venció el .*2027: no se pueden firmar/],
    ['not_yet_valid', 'alert', /^El certificado digital será válido a partir del 31 dic 2025:/],
  ] as const)('warns about a certificate that is %s', async (state, role, message) => {
    routes({ active: { ...ACTIVE, state }, superseded: [] });
    renderAsTenantPage(<CertificateNotice />);

    expect((await screen.findByRole(role)).textContent).toMatch(message);
  });

  it('says nothing about a valid certificate', async () => {
    const fetchMock = routes({ active: ACTIVE, superseded: [] });
    const { container } = renderAsTenantPage(<CertificateNotice />);

    await vi.waitFor(() => expect(requestsMade(fetchMock)).toContain('GET /api/certificates'));
    expect(container.textContent).toBe('');
  });

  it('says nothing on the certificate page itself, which says more', async () => {
    pathname.current = '/certificado';
    routes(NO_CERTIFICATE);
    const { container } = renderAsTenantPage(<CertificateNotice />);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toBe('');
  });

  it('never asks without the permission to manage the certificate', async () => {
    const fetchMock = routes(NO_CERTIFICATE);
    const { container } = renderAsTenantPage(<CertificateNotice />, ['billing.invoices.view']);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toBe('');
    expect(requestsMade(fetchMock)).toEqual([]);
  });
});
