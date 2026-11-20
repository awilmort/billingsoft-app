/** @vitest-environment jsdom */
import type {
  CardSubscriptionsResponse,
  DiagnosticsResponse,
  EventLogResponse,
  OrganizationDiagnostic,
} from '@billingsoft/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, stubApi } from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { BILLING_API } from './fixtures';
import { DiagnosticsTab } from './diagnostics-tab';

afterEach(() => {
  vi.unstubAllGlobals();
});

const NOW = '2026-11-19T01:00:00.000Z';
const ORGANIZATION = { id: '65f000000000000000000001', name: 'Hotel Ejemplo SRL' };

const DIAGNOSTICS: DiagnosticsResponse = {
  generatedAt: NOW,
  mode: 'live',
  enforced: false,
  checks: [
    {
      id: 'webhook',
      area: 'webhook',
      severity: 'ok',
      title: 'El webhook está activo',
      detail: 'Sin fallos seguidos.',
    },
    {
      id: 'missed_renewals',
      area: 'subscriptions',
      severity: 'fail',
      title: '1 renovación(es) esperada(s) sin registrar',
      detail: 'El término pagado terminó.',
      hint: 'Inspecciónela.',
      organizations: [ORGANIZATION],
    },
  ],
  eventTypes: [
    { type: 'customer.subscription.updated', count: 2, lastAt: NOW, handled: true },
    { type: 'payment_intent.created', count: 1, lastAt: NOW, handled: false },
  ],
};

const LOG: EventLogResponse = {
  items: [
    {
      id: 'e1',
      eventId: 'evt_1',
      type: 'customer.subscription.updated',
      status: 'processed',
      attempts: 1,
      receivedAt: NOW,
      summary: 'La suscripción sub_1 ahora está «active».',
      organization: ORGANIZATION,
      facts: { status: 'active', latest_invoice: 'in_1' },
      shape: ['data.id: string', 'data.status: string'],
    },
  ],
  types: ['customer.subscription.updated'],
  hasMore: false,
};

const SUBSCRIPTIONS: CardSubscriptionsResponse = {
  items: [
    {
      organizationId: ORGANIZATION.id,
      name: ORGANIZATION.name,
      status: 'active',
      billingInterval: 'monthly',
      amount: 944,
      paidPeriods: 1,
      paidThrough: '2026-12-13T04:00:00.000Z',
      createdAt: NOW,
    },
  ],
};

const INSPECTION: OrganizationDiagnostic = {
  generatedAt: NOW,
  organization: {
    ...ORGANIZATION,
    plan: 'pro',
    environment: 'ecf',
    access: 'active',
  },
  billingsoft: {
    mandate: {
      status: 'active',
      amount: 944,
      billingInterval: 'monthly',
      paidPeriods: 1,
      subscriptionId: 'sub_1',
      createdAt: NOW,
      pastDueSince: null,
    },
    term: {
      anchorAt: NOW,
      paidThrough: '2026-12-13T04:00:00.000Z',
      periods: 1,
      canceledAt: null,
    },
    trialEndsAt: null,
    packBalance: 0,
    charges: [
      {
        number: 'COB-000001',
        kind: 'subscription',
        status: 'paid',
        total: 944,
        createdAt: NOW,
        payment: {
          status: 'recorded',
          amount: 944,
          paymentRef: 'in_1',
          ecf: 'E310000000001',
          ecfError: null,
        },
      },
    ],
  },
  handypay: {
    asked: true,
    subscription: {
      id: 'sub_1',
      status: 'past_due',
      amount: 944,
      interval: 'month',
      currentPeriodEnd: '2026-12-13T04:00:00.000Z',
      cancelAtPeriodEnd: false,
    },
  },
  findings: [
    {
      id: 'status',
      area: 'comparison',
      severity: 'fail',
      title: 'El estado no coincide',
      detail: 'BillingSoft: active. HandyPay: past_due.',
      hint: 'Falta un evento customer.subscription.updated.',
    },
  ],
  events: [],
};

const show = (extra: Parameters<typeof stubApi>[0] = {}) => {
  const fetchMock = stubApi({
    [`${BILLING_API}/collections/diagnostics`]: { status: 200, body: DIAGNOSTICS },
    [`${BILLING_API}/collections/events/log`]: { status: 200, body: LOG },
    [`${BILLING_API}/collections/subscriptions`]: { status: 200, body: SUBSCRIPTIONS },
    ...extra,
  });
  renderWithProviders(<DiagnosticsTab />);
  return fetchMock;
};

const openView = (name: string) =>
  fireEvent.click(screen.getByRole('tab', { name: new RegExp(name) }));

describe('the HandyPay diagnostics', () => {
  it('shows what needs attention first and keeps what is fine one click away', async () => {
    show();

    expect(await screen.findByText('1 renovación(es) esperada(s) sin registrar')).toBeDefined();
    expect(screen.getByText(/Inspecciónela\./)).toBeDefined();
    expect(screen.getByText(/1 con falla/)).toBeDefined();
    // Fine checks and the event types are folded away until asked for.
    expect(screen.queryByText('El webhook está activo')).toBeNull();
    expect(screen.queryByText('BillingSoft no lo usa')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Mostrar 1 verificación correcta/ }));
    expect(screen.getByText('El webhook está activo')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Lo que HandyPay ha enviado/ }));
    expect(screen.getByText('BillingSoft no lo usa')).toBeDefined();
  });

  it('says all is in order when nothing fails or warns', async () => {
    show({
      [`${BILLING_API}/collections/diagnostics`]: {
        status: 200,
        body: { ...DIAGNOSTICS, checks: [DIAGNOSTICS.checks[0]!] },
      },
    });

    expect(await screen.findByText(/Todo en orden/)).toBeDefined();
  });

  it('only one view is on the page at a time', async () => {
    show();
    await screen.findByText('1 renovación(es) esperada(s) sin registrar');

    expect(screen.queryByText('La suscripción sub_1 ahora está «active».')).toBeNull();
    openView('Eventos');
    expect(await screen.findByText('La suscripción sub_1 ahora está «active».')).toBeDefined();
    expect(screen.queryByText('1 renovación(es) esperada(s) sin registrar')).toBeNull();
  });

  it('compares an Organization with what HandyPay says, opened over the view it was asked from', async () => {
    show({
      [`${BILLING_API}/collections/organizations/${ORGANIZATION.id}`]: {
        status: 200,
        body: INSPECTION,
      },
    });

    fireEvent.click(
      await screen.findByRole('button', { name: `Inspeccionar ${ORGANIZATION.name}` }),
    );

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('El estado no coincide')).toBeDefined();
    expect(within(dialog).getByText('BillingSoft: active. HandyPay: past_due.')).toBeDefined();
    expect(within(dialog).getByText('E310000000001', { exact: false })).toBeDefined();
    expect(within(dialog).getByText('past_due')).toBeDefined();
    // The check it came from is still there behind it.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('inspects from the list of subscriptions too, and finds one by name or state', async () => {
    show({
      [`${BILLING_API}/collections/subscriptions`]: {
        status: 200,
        body: {
          items: [
            ...SUBSCRIPTIONS.items,
            {
              ...SUBSCRIPTIONS.items[0]!,
              organizationId: 'b',
              name: 'Ferretería Díaz',
              status: 'canceled',
            },
          ],
        },
      },
      [`${BILLING_API}/collections/organizations/${ORGANIZATION.id}`]: {
        status: 200,
        body: INSPECTION,
      },
    });
    await screen.findByText('1 renovación(es) esperada(s) sin registrar');
    openView('Suscripciones');

    expect(await screen.findByText('Ferretería Díaz')).toBeDefined();
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'canceled' } });
    expect(screen.queryByText(ORGANIZATION.name)).toBeNull();
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Buscar'), { target: { value: 'hotel' } });
    expect(screen.queryByText('Ferretería Díaz')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Inspeccionar' }));
    expect(await screen.findByText('El estado no coincide')).toBeDefined();
  });

  it('pages a long list of subscriptions instead of showing them all', async () => {
    const many = Array.from({ length: 40 }, (_, index) => ({
      ...SUBSCRIPTIONS.items[0]!,
      organizationId: `o${index}`,
      name: `Organización ${String(index).padStart(2, '0')}`,
    }));
    show({
      [`${BILLING_API}/collections/subscriptions`]: { status: 200, body: { items: many } },
    });
    await screen.findByText('1 renovación(es) esperada(s) sin registrar');
    openView('Suscripciones');

    expect(await screen.findByText('Organización 00')).toBeDefined();
    expect(screen.queryByText('Organización 39')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(screen.getByText('Organización 15')).toBeDefined();
  });

  it('shows each delivery with what it said, and its values and shape on demand', async () => {
    show();
    await screen.findByText('1 renovación(es) esperada(s) sin registrar');
    openView('Eventos');

    await screen.findByText('La suscripción sub_1 ahora está «active».');
    expect(screen.queryByText('data.status: string', { exact: false })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Detalles/ }));
    expect(screen.getByText('latest_invoice')).toBeDefined();
    expect(screen.getByText(/data\.status: string/)).toBeDefined();
  });

  it('filters the log by status, and searches what is loaded', async () => {
    const fetchMock = show({
      [`${BILLING_API}/collections/events/log?status=failed`]: {
        status: 200,
        body: { items: [], types: [], hasMore: false },
      },
    });
    await screen.findByText('1 renovación(es) esperada(s) sin registrar');
    openView('Eventos');

    await screen.findByText('La suscripción sub_1 ahora está «active».');
    fireEvent.change(screen.getByLabelText('Buscar'), { target: { value: 'nada así' } });
    expect(await screen.findByText('No hay eventos con ese filtro.')).toBeDefined();
    fireEvent.change(screen.getByLabelText('Buscar'), { target: { value: '' } });

    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'failed' } });

    expect(await screen.findByText('No hay eventos con ese filtro.')).toBeDefined();
    await waitFor(() =>
      expect(requestsMade(fetchMock).some((url) => url.includes('events/log?status=failed'))).toBe(
        true,
      ),
    );
  });

  it('runs the checks again when asked', async () => {
    const fetchMock = show();
    await screen.findByText('1 renovación(es) esperada(s) sin registrar');

    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar verificaciones' }));

    await waitFor(() =>
      expect(
        requestsMade(fetchMock).filter((url) => url.endsWith('/collections/diagnostics')),
      ).toHaveLength(2),
    );
  });
});
