/** @vitest-environment jsdom */
import type { ReceivedDocumentDetail, ReceivedDocumentListResponse } from '@billingsoft/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { renderAsTenantPage } from '@/test/render';
import { ReceivedDetail, ReceivedList } from './received';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/recibidos',
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const SUMMARY = {
  id: '0123456789abcdef01234567',
  type: '31',
  encf: 'E310000000042',
  issuerRnc: '130000009',
  issuerName: 'Suplidora Externa, S.R.L.',
  issuedOn: '2026-10-22',
  total: '2950.00',
  receivedAt: '2026-10-22T14:00:00.000Z',
  decision: null,
} as const;

const DETAIL: ReceivedDocumentDetail = {
  ...SUMMARY,
  itbisTotal: '450.00',
  securityCode: 'Ab3x9Q',
  fileName: '130000009E310000000042.xml',
  approval: null,
  deliveries: [],
};

const DECIDED: ReceivedDocumentDetail = {
  ...DETAIL,
  decision: 'rejected',
  approval: {
    decision: 'rejected',
    reason: 'Mercancía no recibida',
    decidedAt: '2026-10-23T14:00:00.000Z',
    decidedBy: 'Carla',
  },
  deliveries: [
    {
      target: 'dgii',
      status: 'delivered',
      attempts: 1,
      lastAttemptAt: '2026-10-23T14:00:00.000Z',
      deliveredAt: '2026-10-23T14:00:00.000Z',
      messages: [],
    },
    {
      target: 'issuer',
      status: 'failed',
      attempts: 9,
      lastAttemptAt: '2026-10-26T14:00:00.000Z',
      messages: ['No se pudo conectar con el destinatario.'],
    },
  ],
};

const PATH = `/api/received/${DETAIL.id}`;
const page = (documents: ReceivedDocumentListResponse['documents'], total = documents.length) => ({
  status: 200,
  body: { documents, page: 1, pageSize: 25, total },
});

describe('ReceivedList', () => {
  it('lists the documents received, with their issuer and decision', async () => {
    stubApi({
      '/api/received?page=1': page([
        SUMMARY,
        { ...SUMMARY, id: '0123456789abcdef01234568', encf: 'E310000000043', decision: 'approved' },
      ]),
    });
    renderAsTenantPage(<ReceivedList />);

    const link = await screen.findByRole('link', { name: 'E310000000042' });
    expect(link.getAttribute('href')).toBe(`/recibidos/${SUMMARY.id}`);
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows[0]!.textContent).toContain('Suplidora Externa, S.R.L.');
    expect(rows[0]!.textContent).toContain('RNC 130000009');
    expect(rows[0]!.textContent).toContain('2,950.00');
    expect(within(rows[0]!).getByText('Por decidir')).toBeDefined();
    expect(within(rows[1]!).getByText('Aprobado')).toBeDefined();
  });

  it('filters by decision and searches, asking the API for exactly that', async () => {
    const fetchMock = stubApi({
      '/api/received?page=1': page([SUMMARY]),
      '/api/received?page=1&filter=undecided': page([SUMMARY]),
      '/api/received?page=1&filter=undecided&q=Suplidora': page([]),
    });
    renderAsTenantPage(<ReceivedList />);
    await screen.findByRole('link', { name: 'E310000000042' });

    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'undecided' } });
    await vi.waitFor(() =>
      expect(requestsMade(fetchMock)).toContain('GET /api/received?page=1&filter=undecided'),
    );
    fireEvent.change(screen.getByLabelText('Buscar por emisor, RNC o e-NCF'), {
      target: { value: '  Suplidora ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));

    expect(await screen.findByText('Ningún documento coincide con la búsqueda.')).toBeDefined();
    expect(requestsMade(fetchMock)).toContain(
      'GET /api/received?page=1&filter=undecided&q=Suplidora',
    );
  });

  it('says when nothing has been received', async () => {
    stubApi({ '/api/received?page=1': page([]) });
    renderAsTenantPage(<ReceivedList />);

    expect(await screen.findByText('Todavía no ha recibido documentos.')).toBeDefined();
  });
});

describe('ReceivedDetail', () => {
  it('shows the document and its files', async () => {
    stubApi({ [PATH]: { status: 200, body: { document: DETAIL } } });
    renderAsTenantPage(<ReceivedDetail id={DETAIL.id} />);

    expect(await screen.findByRole('heading', { name: 'E310000000042' })).toBeDefined();
    expect(screen.getByText(/RNC 130000009/)).toBeDefined();
    expect(screen.getByText('DOP 450.00')).toBeDefined();
    expect(screen.getByText('Ab3x9Q')).toBeDefined();
    expect(
      screen.getByRole('link', { name: 'Ver representación impresa (PDF)' }).getAttribute('href'),
    ).toBe(`${PATH}/pdf`);
    expect(screen.getByRole('link', { name: 'Descargar XML' }).getAttribute('href')).toBe(
      `${PATH}/xml`,
    );
    expect(
      screen.getByRole('link', { name: 'Descargar acuse de recibo (ARECF)' }).getAttribute('href'),
    ).toBe(`${PATH}/acknowledgment`);
  });

  it('approves the document', async () => {
    const fetchMock = stubApi({
      [PATH]: { status: 200, body: { document: DETAIL } },
      [`POST ${PATH}/decision`]: {
        status: 201,
        body: {
          document: {
            ...DECIDED,
            decision: 'approved',
            approval: { ...DECIDED.approval!, decision: 'approved', reason: undefined },
          },
        },
      },
    });
    renderAsTenantPage(<ReceivedDetail id={DETAIL.id} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Aprobar documento' }));

    expect(await screen.findByText('Envíos de la decisión')).toBeDefined();
    const index = requestsMade(fetchMock).indexOf(`POST ${PATH}/decision`);
    expect(sentBody(fetchMock, index)).toEqual({ decision: 'approved' });
  });

  it('asks for the reason itself before sending anything, then rejects the document with it', async () => {
    const fetchMock = stubApi({
      [PATH]: { status: 200, body: { document: DETAIL } },
      [`POST ${PATH}/decision`]: { status: 201, body: { document: DECIDED } },
    });
    renderAsTenantPage(<ReceivedDetail id={DETAIL.id} />);

    fireEvent.click(await screen.findByLabelText('Rechazar'));
    fireEvent.click(screen.getByRole('button', { name: 'Rechazar documento' }));
    expect(await screen.findByText('Indique el motivo del rechazo.')).toBeDefined();
    expect(requestsMade(fetchMock)).not.toContain(`POST ${PATH}/decision`);

    fireEvent.change(screen.getByLabelText('Motivo del rechazo'), {
      target: { value: 'Mercancía no recibida' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Rechazar documento' }));

    expect(await screen.findByText('Motivo: Mercancía no recibida')).toBeDefined();
    const last = requestsMade(fetchMock).lastIndexOf(`POST ${PATH}/decision`);
    expect(sentBody(fetchMock, last)).toEqual({
      decision: 'rejected',
      reason: 'Mercancía no recibida',
    });
  });

  it('shows what the API still refuses next to the field', async () => {
    stubApi({
      [PATH]: { status: 200, body: { document: DETAIL } },
      [`POST ${PATH}/decision`]: {
        status: 400,
        body: {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Revise los datos ingresados.',
            fields: { reason: 'El DGII no acepta ese motivo.' },
          },
        },
      },
    });
    renderAsTenantPage(<ReceivedDetail id={DETAIL.id} />);

    fireEvent.click(await screen.findByLabelText('Rechazar'));
    fireEvent.change(screen.getByLabelText('Motivo del rechazo'), {
      target: { value: 'No lo pedí' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Rechazar documento' }));

    expect(await screen.findByText('El DGII no acepta ese motivo.')).toBeDefined();
  });

  it('offers no decision to a role that can only view', async () => {
    stubApi({ [PATH]: { status: 200, body: { document: DETAIL } } });
    renderAsTenantPage(<ReceivedDetail id={DETAIL.id} />, ['billing.received.view']);

    await screen.findByRole('heading', { name: 'E310000000042' });
    expect(screen.queryByRole('button', { name: 'Aprobar documento' })).toBeNull();
  });

  it('shows the decision, by whom, and where each delivery stands; retries a failed one', async () => {
    const fetchMock = stubApi({
      [PATH]: { status: 200, body: { document: DECIDED } },
      [`POST ${PATH}/deliveries/issuer/retry`]: {
        status: 200,
        body: {
          document: {
            ...DECIDED,
            deliveries: [
              DECIDED.deliveries[0]!,
              { ...DECIDED.deliveries[1]!, status: 'delivered', messages: [] },
            ],
          },
        },
      },
    });
    renderAsTenantPage(<ReceivedDetail id={DETAIL.id} />);

    const section = within(
      (await screen.findByRole('heading', { name: 'Aprobación comercial' })).closest('section')!,
    );
    expect(section.getByText('Rechazado')).toBeDefined();
    expect(section.getByText(/por Carla$/)).toBeDefined();
    expect(section.getByText('Motivo: Mercancía no recibida')).toBeDefined();
    const [dgii, issuer] = section.getAllByRole('listitem');
    expect(dgii!.textContent).toContain('DGII');
    expect(dgii!.textContent).toContain('Entregado');
    expect(dgii!.textContent).toContain('1 intento');
    expect(issuer!.textContent).toContain('Falló');
    expect(issuer!.textContent).toContain('9 intentos');
    expect(issuer!.textContent).toContain('No se pudo conectar con el destinatario.');
    expect(within(dgii!).queryByRole('button', { name: 'Reintentar' })).toBeNull();

    fireEvent.click(within(issuer!).getByRole('button', { name: 'Reintentar' }));

    await vi.waitFor(() =>
      expect(section.queryByRole('button', { name: 'Reintentar' })).toBeNull(),
    );
    expect(requestsMade(fetchMock)).toContain(`POST ${PATH}/deliveries/issuer/retry`);
  });
});
