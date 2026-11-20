/** @vitest-environment jsdom */
import type {
  CardSubscriptionsResponse,
  DiagnosticsResponse,
  EventLogResponse,
  OrganizationDiagnostic,
} from '@billingsoft/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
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

describe('the HandyPay diagnostics', () => {
  it('lists the checks with the failing ones first, each with what to do', async () => {
    show();

    const failing = await screen.findByText('1 renovación(es) esperada(s) sin registrar');
    const fine = screen.getByText('El webhook está activo');
    expect(failing.compareDocumentPosition(fine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(/Inspecciónela\./)).toBeDefined();
    expect(screen.getByText('BillingSoft no lo usa')).toBeDefined();
    expect(screen.getByText(/1 con falla/)).toBeDefined();
  });

  it('compares an Organization with what HandyPay says, from a check or from the list', async () => {
    show({
      [`${BILLING_API}/collections/organizations/${ORGANIZATION.id}`]: {
        status: 200,
        body: INSPECTION,
      },
    });

    fireEvent.click(
      await screen.findByRole('button', { name: `Inspeccionar ${ORGANIZATION.name}` }),
    );

    expect(await screen.findByText('El estado no coincide')).toBeDefined();
    expect(screen.getByText('BillingSoft: active. HandyPay: past_due.')).toBeDefined();
    expect(screen.getByText('E310000000001', { exact: false })).toBeDefined();
    expect(screen.getByText('past_due')).toBeDefined();
  });

  it('shows each delivery with what it said, and its values and shape on demand', async () => {
    show();

    await screen.findByText('La suscripción sub_1 ahora está «active».');
    expect(screen.queryByText('data.status: string', { exact: false })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Detalles/ }));
    expect(screen.getByText('latest_invoice')).toBeDefined();
    expect(screen.getByText(/data\.status: string/)).toBeDefined();
  });

  it('filters the log by status', async () => {
    const fetchMock = show({
      [`${BILLING_API}/collections/events/log?status=failed`]: {
        status: 200,
        body: { items: [], types: [], hasMore: false },
      },
    });

    await screen.findByText('La suscripción sub_1 ahora está «active».');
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
    await screen.findByText('El webhook está activo');

    fireEvent.click(screen.getByRole('button', { name: 'Ejecutar verificaciones' }));

    await waitFor(() =>
      expect(
        requestsMade(fetchMock).filter((url) => url.endsWith('/collections/diagnostics')),
      ).toHaveLength(2),
    );
  });
});
