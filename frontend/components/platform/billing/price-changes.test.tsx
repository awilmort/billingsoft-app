/** @vitest-environment jsdom */
import type { PriceChange } from '@billingsoft/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { BILLING_API, BILLING_ORGANIZATION, PLANS, pageOf } from './fixtures';
import { OrganizationsTab } from './organizations-tab';
import { PlansTab } from './plans-tab';

afterEach(() => {
  vi.unstubAllGlobals();
});

const CHANGE: PriceChange = {
  id: 'pc1',
  effectiveOn: '2026-12-20',
  prices: { essential: 500, pro: 900, max: 1600, business: 4500, scale: 10_000, partner: 1600 },
  status: 'scheduled',
  announcedAt: '2026-11-18T15:00:00.000Z',
  createdBy: 'ops@billingsoft.net',
  createdAt: '2026-11-18T15:00:00.000Z',
  affected: 4,
  authorized: 1,
};

const show = (changes: PriceChange[], extra: Parameters<typeof stubApi>[0] = {}) => {
  const fetchMock = stubApi({
    [`${BILLING_API}/plans`]: { status: 200, body: { plans: PLANS } },
    [`${BILLING_API}/price-changes`]: { status: 200, body: { changes } },
    ...extra,
  });
  renderWithProviders(<PlansTab />);
  return fetchMock;
};

describe('price changes for current subscribers', () => {
  it('shows the pending change: its day, its prices and how many confirmed', async () => {
    show([CHANGE]);

    expect(await screen.findByText(/Programado para el/)).toBeDefined();
    expect(screen.getByText('1 de 4 confirmaron')).toBeDefined();
    expect(screen.getByText('RD$900')).toBeDefined();
    expect(screen.getByText(/quien no confirmó deja de renovarse/)).toBeDefined();
  });

  it('cancels it', async () => {
    const fetchMock = show([CHANGE], {
      [`DELETE ${BILLING_API}/price-changes/pc1`]: { status: 204 },
    });

    const section = (await screen.findByText(/Programado para el/)).closest('section')!;
    fireEvent.click(within(section).getByRole('button', { name: 'Cancelar' }));

    await waitFor(() =>
      expect(requestsMade(fetchMock)).toContain(`DELETE ${BILLING_API}/price-changes/pc1`),
    );
  });

  it('schedules new prices from the current ones, and tells how much notice it needs', async () => {
    const fetchMock = show([], {
      [`POST ${BILLING_API}/price-changes`]: {
        status: 201,
        body: { change: CHANGE },
      },
    });

    expect(await screen.findByText(/Al menos 30 días a partir de hoy/)).toBeDefined();
    const pro = screen.getByLabelText('Pro') as HTMLInputElement;
    expect(pro.value).toBe('950');
    fireEvent.change(pro, { target: { value: '1000' } });
    fireEvent.change(screen.getByLabelText('Fecha en que rige'), {
      target: { value: '2026-12-31' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Programar y avisar' }));

    await waitFor(() =>
      expect(requestsMade(fetchMock)).toContain(`POST ${BILLING_API}/price-changes`),
    );
    const index = requestsMade(fetchMock).indexOf(`POST ${BILLING_API}/price-changes`);
    expect(sentBody(fetchMock, index)).toEqual({
      effectiveOn: '2026-12-31',
      prices: {
        essential: 475,
        pro: 1000,
        max: 1500,
        business: 4500,
        scale: 10_000,
        partner: 1500,
      },
    });
  });

  it('keeps the history of earlier changes out of the way', async () => {
    show([{ ...CHANGE, status: 'applied', appliedAt: '2026-12-20T04:00:00.000Z' }]);

    expect(await screen.findByText('Cambios anteriores')).toBeDefined();
    expect(screen.queryByText(/Programado para el/)).toBeNull();
  });
});

describe('an Organization that pays by card, in the Organizations tab', () => {
  const PREPAID = {
    ...BILLING_ORGANIZATION,
    manual: false,
    notCharged: 'card' as const,
    access: 'active' as const,
    paidThrough: '2026-12-13T04:00:00.000Z',
    packs: 40,
  };
  const showTab = (extra: Parameters<typeof stubApi>[0] = {}) => {
    const fetchMock = stubApi({
      [`${BILLING_API}/organizations?page=1`]: { status: 200, body: pageOf([PREPAID]) },
      ...extra,
    });
    renderWithProviders(<OrganizationsTab />);
    return fetchMock;
  };

  it('shows where it stands, until when it is paid and what it bought', async () => {
    showTab();

    expect(await screen.findByText('Al día')).toBeDefined();
    expect(screen.getByText(/Pagado hasta el/)).toBeDefined();
    expect(screen.getByText(/40 transacciones compradas/)).toBeDefined();
  });

  it('gives it time with the reason, and sends nothing without one', async () => {
    const fetchMock = showTab({
      [`POST ${BILLING_API}/organizations/o1/grant`]: {
        status: 200,
        body: { organization: PREPAID },
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Editar cobro' }));
    const dialog = await screen.findByRole('dialog');

    const give = within(dialog).getByRole('button', { name: 'Dar tiempo' }) as HTMLButtonElement;
    expect(give.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Motivo'), {
      target: { value: 'Cortesía por la caída del 12' },
    });
    fireEvent.change(within(dialog).getByLabelText('Días'), { target: { value: '10' } });
    expect(give.disabled).toBe(false);
    fireEvent.click(give);

    await waitFor(() =>
      expect(requestsMade(fetchMock)).toContain(`POST ${BILLING_API}/organizations/o1/grant`),
    );
    const index = requestsMade(fetchMock).indexOf(`POST ${BILLING_API}/organizations/o1/grant`);
    expect(sentBody(fetchMock, index)).toEqual({
      days: 10,
      reason: 'Cortesía por la caída del 12',
    });
  });

  it('is not offered time when an operator bills it by hand', async () => {
    stubApi({
      [`${BILLING_API}/organizations?page=1`]: {
        status: 200,
        body: pageOf([{ ...BILLING_ORGANIZATION, manual: true }]),
      },
    });
    renderWithProviders(<OrganizationsTab />);

    fireEvent.click(await screen.findByRole('button', { name: 'Editar cobro' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: 'Dar tiempo' })).toBeNull();
  });
});
