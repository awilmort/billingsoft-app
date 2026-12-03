/** @vitest-environment jsdom */
import {
  CERTIFICATION_STAGES,
  SIMULATION_REQUIREMENTS,
  type CertificationState,
  type EmbedTokenResponse,
} from '@billingsoft/shared';
import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEmbedToken } from '@/lib/api';
import {
  requestsMade,
  sentBody,
  stubApi,
  UNAUTHENTICATED,
  type StubResponse,
} from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { CertificationEmbed } from './certification-embed';

const FRAME = 'https://app.pilloto.example';
const SECRET = 'the-one-time-secret-of-the-url';
const TOKEN = 'the-token-of-the-session';

const SESSION: EmbedTokenResponse = {
  token: TOKEN,
  expiresAt: '2026-12-03T12:30:00.000Z',
  components: ['certificate', 'certification'],
};

const NOT_STARTED: CertificationState = {
  started: false,
  environment: 'testecf',
  mode: 'guided',
  hasPortalPassword: false,
  automation: { phase: 'needs_password' },
  certificateReady: false,
  stages: CERTIFICATION_STAGES.map((stage, index) => ({
    stage,
    status: index === 0 ? 'current' : 'upcoming',
    markedComplete: false,
    confirmations: [],
  })),
  simulation: {
    phase: 'ready',
    requirements: SIMULATION_REQUIREMENTS.map(({ id, required }) => ({
      id,
      required,
      accepted: 0,
      status: 'pending',
      messages: [],
    })),
  },
  forms: {
    softwareName: 'BillingSoft',
    softwareVersion: '1',
    receptionUrl: 'https://api.billingsoft.net/fe/recepcion/api/ecf',
    approvalUrl: 'https://api.billingsoft.net/fe/aprobacioncomercial/api/ecf',
  },
};

const NO_CERTIFICATE = { active: null, superseded: [] };

const routes = (
  session: StubResponse = { status: 200, body: SESSION },
  extra: Record<string, StubResponse | (() => StubResponse)> = {},
) =>
  stubApi({
    'POST /api/embed/exchange': session,
    '/api/embed/certificates': { status: 200, body: NO_CERTIFICATE },
    '/api/embed/certification': { status: 200, body: NOT_STARTED },
    ...extra,
  });

/** The page the partner's server's URL opens: its secret in the fragment, `origin` in the query. */
const open = (hash = `#${SECRET}`) =>
  window.history.replaceState(null, '', `/embed/certification?lang=es${hash}`);

/** What the page tells the page that frames it. */
let toFramingPage: ReturnType<typeof vi.fn>;

beforeEach(() => {
  toFramingPage = vi.fn();
  vi.spyOn(window, 'parent', 'get').mockReturnValue({
    postMessage: toFramingPage,
  } as unknown as Window);
  open();
});

afterEach(() => {
  setEmbedToken(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const told = (type: string) =>
  toFramingPage.mock.calls.filter(([message]) => (message as { type: string }).type === type);

describe('CertificationEmbed', () => {
  it('trades the secret in the URL for a token, and takes the secret out of the address bar', async () => {
    const fetchMock = routes();

    renderWithProviders(<CertificationEmbed origin={FRAME} locale="es" />);

    expect(await screen.findByText('Certificado digital')).toBeDefined();
    expect(sentBody(fetchMock, 0)).toEqual({ secret: SECRET, origin: FRAME });
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('?lang=es');
  });

  it('calls the API under /api/embed with the token, and nothing else of the dashboard', async () => {
    const fetchMock = routes();

    renderWithProviders(<CertificationEmbed origin={FRAME} locale="es" />);
    await screen.findByText('Certificación ante la DGII');

    expect(requestsMade(fetchMock).sort()).toEqual([
      'GET /api/embed/certificates',
      'GET /api/embed/certification',
      'POST /api/embed/exchange',
    ]);
    const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/embed/certificates')!;
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect((init as RequestInit).credentials).toBe('omit');
  });

  it('tells the page that frames it, and only that origin, when it is ready', async () => {
    routes();

    renderWithProviders(<CertificationEmbed origin={FRAME} locale="es" />);
    await screen.findByText('Certificado digital');

    expect(toFramingPage).toHaveBeenCalledWith({ type: 'billingsoft:ready' }, FRAME);
    for (const [, target] of toFramingPage.mock.calls) expect(target).toBe(FRAME);
  });

  it('is told nothing to anyone when it is a page of its own', async () => {
    routes();

    renderWithProviders(<CertificationEmbed locale="es" />);
    await screen.findByText('Certificado digital');

    expect(toFramingPage).not.toHaveBeenCalled();
  });

  it('shows only what its session was made to show', async () => {
    const fetchMock = routes({
      status: 200,
      body: { ...SESSION, components: ['certification'] },
    });

    renderWithProviders(<CertificationEmbed origin={FRAME} locale="es" />);
    await screen.findByText('Certificación ante la DGII');

    expect(screen.queryByText('Certificado digital')).toBeNull();
    expect(requestsMade(fetchMock)).not.toContain('GET /api/embed/certificates');
  });

  it('never names BillingSoft, nor offers the dashboard’s guided way', async () => {
    routes();

    const { container } = renderWithProviders(<CertificationEmbed origin={FRAME} locale="es" />);
    await screen.findByText('Contraseña del portal de certificación');

    expect(container.textContent).not.toMatch(/BillingSoft/i);
    expect(screen.queryByText(/asistente paso a paso/)).toBeNull();
  });

  it('names nothing of BillingSoft either once the certification is running', async () => {
    routes(undefined, {
      '/api/embed/certification': {
        status: 200,
        body: {
          ...NOT_STARTED,
          started: true,
          mode: 'automated',
          environment: 'certecf',
          hasPortalPassword: true,
          certificateReady: true,
          automation: { phase: 'blocked', activity: 'portal_unreachable', hint: 'support' },
        },
      },
    });

    const { container } = renderWithProviders(<CertificationEmbed origin={FRAME} locale="en" />, {
      locale: 'en',
    });
    await screen.findByText(/Contact support/);

    expect(container.textContent).not.toMatch(/BillingSoft/i);
  });

  it('keeps the person on the screen with the way back the session named', async () => {
    routes({ status: 200, body: { ...SESSION, returnUrl: 'https://app.pilloto.example/ok' } });

    renderWithProviders(<CertificationEmbed locale="es" />);

    const back = await screen.findByRole('link', { name: 'Volver' });
    expect(back.getAttribute('href')).toBe('https://app.pilloto.example/ok');
  });

  it('says the link is no good, and asks for nothing more, when the secret was already used', async () => {
    const fetchMock = routes({ status: 401, body: UNAUTHENTICATED.body });

    renderWithProviders(<CertificationEmbed origin={FRAME} locale="es" />);

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Este enlace no es válido o ya fue usado. Vuelva a abrir esta página desde la aplicación.',
    );
    expect(requestsMade(fetchMock)).toEqual(['POST /api/embed/exchange']);
  });

  it('says the link is no good, and calls nothing, when opened without a secret', async () => {
    open('');
    const fetchMock = routes();

    renderWithProviders(<CertificationEmbed origin={FRAME} locale="es" />);

    expect(await screen.findByRole('alert')).toBeDefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('tells the page that frames it when the session ends, and shows that it did', async () => {
    let ended = false;
    routes(undefined, {
      '/api/embed/certificates': () =>
        ended ? UNAUTHENTICATED : { status: 200, body: NO_CERTIFICATE },
    });
    const { queryClient } = renderWithProviders(<CertificationEmbed origin={FRAME} locale="es" />);
    await screen.findByText('Certificado digital');

    ended = true;
    await queryClient.invalidateQueries({ queryKey: ['certificates'] });

    await waitFor(() => expect(told('billingsoft:expired')).toHaveLength(1));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'La sesión terminó. Vuelva a abrir esta página desde la aplicación.',
    );
  });

  it('tells the page that frames it when a certificate was uploaded, not for the one already there', async () => {
    const active = {
      id: '0123456789abcdef01234567',
      holder: 'Ana Pérez',
      issuer: 'DigiFirma CA',
      fingerprint: 'ffff0000',
      validFrom: '2026-01-01T00:00:00.000Z',
      validTo: '2027-12-31T23:59:59.000Z',
      uploadedAt: '2026-10-22T14:00:00.000Z',
      uploadedBy: 'Pilloto',
      state: 'valid',
    };
    let uploaded = false;
    routes(undefined, {
      '/api/embed/certificates': () => ({
        status: 200,
        body: uploaded ? { active, superseded: [] } : NO_CERTIFICATE,
      }),
    });
    const { queryClient } = renderWithProviders(<CertificationEmbed origin={FRAME} locale="es" />);
    // The first reading, what was there already:
    await screen.findByText(/La organización no tiene un certificado\./);
    expect(told('billingsoft:uploaded')).toHaveLength(0);

    uploaded = true;
    await queryClient.invalidateQueries({ queryKey: ['certificates'] });

    await waitFor(() => expect(told('billingsoft:uploaded')).toHaveLength(1));
    expect(told('billingsoft:uploaded')[0]![0]).toEqual({
      type: 'billingsoft:uploaded',
      state: 'valid',
    });
  });

  it('tells the page that frames it where the certification stands when it moves', async () => {
    let state: CertificationState = NOT_STARTED;
    routes(undefined, { '/api/embed/certification': () => ({ status: 200, body: state }) });
    const { queryClient } = renderWithProviders(<CertificationEmbed origin={FRAME} locale="es" />);
    // The first reading, where it already was:
    await screen.findByText('Contraseña del portal de certificación');
    expect(told('billingsoft:progress')).toHaveLength(0);

    state = {
      ...NOT_STARTED,
      started: true,
      mode: 'automated',
      environment: 'certecf',
      hasPortalPassword: true,
      automation: { phase: 'running', portalStep: 2, activity: 'sending_test_set' },
    };
    await queryClient.invalidateQueries({ queryKey: ['certification'] });

    await waitFor(() => expect(told('billingsoft:progress')).toHaveLength(1));
    expect(told('billingsoft:progress')[0]![0]).toMatchObject({
      process: { status: 'in_progress', phase: 'running', stage: 'data_tests' },
    });
  });
});
