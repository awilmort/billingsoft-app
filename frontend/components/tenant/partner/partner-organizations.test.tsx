/** @vitest-environment jsdom */
import type { PartnerOrganization } from '@billingsoft/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, stubApi } from '@/test/api-stub';
import { renderAsTenantPage } from '@/test/render';
import { PartnerOrganizations } from './partner-organizations';

afterEach(() => {
  vi.unstubAllGlobals();
});

const organization = (changes: Partial<PartnerOrganization> = {}): PartnerOrganization => ({
  id: '0123456789abcdef01234561',
  externalRef: 'tenant_8f2c1a',
  rnc: '131000050',
  razonSocial: 'Hotel Ejemplo, S.R.L.',
  plan: 'pro',
  environment: 'testecf',
  certification: 'not_started',
  certificate: 'none',
  process: { status: 'not_started' },
  isActive: true,
  sandbox: false,
  createdAt: '2026-10-22T14:05:09.000Z',
  ...changes,
});

const page = (organizations: PartnerOrganization[], total = organizations.length) => ({
  status: 200,
  body: { organizations, page: 1, pageSize: 25, total },
});

describe('PartnerOrganizations', () => {
  it('lists the Organizations the partner manages, with where each stands, and offers nothing to change', async () => {
    stubApi({
      '/api/partner/organizations?page=1': page([
        organization(),
        organization({
          id: '0123456789abcdef01234562',
          externalRef: 'tenant_b',
          rnc: '131000051',
          razonSocial: 'Restaurante Mar',
          plan: 'essential',
          certificate: 'valid',
          process: { status: 'certified' },
          certification: 'certified',
          environment: 'ecf',
          isActive: false,
        }),
      ]),
    });
    renderAsTenantPage(<PartnerOrganizations />);

    const hotel = (await screen.findByText('Hotel Ejemplo, S.R.L.')).closest('tr')!;
    expect(within(hotel).getByText('131000050')).toBeDefined();
    expect(within(hotel).getByText('tenant_8f2c1a')).toBeDefined();
    expect(within(hotel).getByText('Pro')).toBeDefined();
    expect(within(hotel).getByText('Sin certificado')).toBeDefined();
    expect(within(hotel).getByText('Sin iniciar')).toBeDefined();
    const restaurant = screen.getByText('Restaurante Mar').closest('tr')!;
    expect(within(restaurant).getByText('Esencial')).toBeDefined();
    expect(within(restaurant).getByText('Vigente')).toBeDefined();
    expect(within(restaurant).getByText('Certificada')).toBeDefined();
    expect(within(restaurant).getByText('Inactiva')).toBeDefined();
    // Read-only: every change goes through the API.
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('marks a customer for testing', async () => {
    stubApi({
      '/api/partner/organizations?page=1': page([
        organization({ razonSocial: 'Demo', rnc: '000123456', sandbox: true }),
        organization({ id: '0123456789abcdef01234562', razonSocial: 'Real' }),
      ]),
    });
    renderAsTenantPage(<PartnerOrganizations />);

    const demo = (await screen.findByText('Demo')).closest('tr')!;
    expect(within(demo).getByText('De prueba')).toBeDefined();
    expect(within(screen.getByText('Real').closest('tr')!).queryByText('De prueba')).toBeNull();
  });

  it('says so when the partner has not added any Organization yet', async () => {
    stubApi({ '/api/partner/organizations?page=1': page([]) });
    renderAsTenantPage(<PartnerOrganizations />);

    expect(await screen.findByText(/todavía no ha agregado ninguna organización/i)).toBeDefined();
  });

  it('goes through the pages', async () => {
    const fetchMock = stubApi({
      '/api/partner/organizations?page=1': {
        status: 200,
        body: { organizations: [organization()], page: 1, pageSize: 1, total: 2 },
      },
      '/api/partner/organizations?page=2': {
        status: 200,
        body: {
          organizations: [organization({ razonSocial: 'Restaurante Mar' })],
          page: 2,
          pageSize: 1,
          total: 2,
        },
      },
    });
    renderAsTenantPage(<PartnerOrganizations />);

    await screen.findByText('Hotel Ejemplo, S.R.L.');
    fireEvent.click(screen.getByRole('button', { name: /siguiente/i }));

    expect(await screen.findByText('Restaurante Mar')).toBeDefined();
    expect(requestsMade(fetchMock)).toContain('GET /api/partner/organizations?page=2');
  });
});
