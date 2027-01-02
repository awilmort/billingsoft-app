/** @vitest-environment jsdom */
import type { MonitoringResponse } from '@billingsoft/shared';
import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubApi } from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { MonitoringBoard } from './monitoring-board';

afterEach(() => {
  vi.unstubAllGlobals();
});

const QUIET: MonitoringResponse = {
  alerts: [],
  resolved: [],
  services: [],
  sla: {
    month: '2026-10',
    targetAvailability: 0.995,
    budgetMinutes: 223,
    downtimeMinutes: 0,
    availability: null,
  },
  traffic: { windowMinutes: 5, requests: 0, serverErrors: 0, errorRate: null, p95Ms: null },
};

const busy: MonitoringResponse = {
  alerts: [
    {
      key: 'api:error-rate',
      source: 'api',
      severity: 'critical',
      title: 'La API responde con muchos errores',
      detail: '4 de 40 solicitudes fallaron.',
      status: 'open',
      openedAt: '2026-10-22T12:00:00.000Z',
    },
    {
      key: 'outage:dgii',
      source: 'dgii',
      severity: 'warning',
      title: 'La DGII no responde',
      detail: 'Tres chequeos seguidos fallaron.',
      status: 'open',
      openedAt: '2026-10-22T11:00:00.000Z',
    },
  ],
  resolved: [
    {
      key: 'sla:at-risk',
      source: 'sla',
      severity: 'warning',
      title: 'La disponibilidad del mes está en riesgo',
      detail: 'Se consumió la mitad.',
      status: 'resolved',
      openedAt: '2026-10-20T11:00:00.000Z',
      resolvedAt: '2026-10-21T11:00:00.000Z',
    },
  ],
  services: [
    {
      target: 'api',
      ok: true,
      checkedAt: '2026-10-22T12:00:00.000Z',
      latencyMs: 120,
      failingFor: 0,
    },
    {
      target: 'dgii',
      ok: false,
      checkedAt: '2026-10-22T12:00:00.000Z',
      latencyMs: 10000,
      failingFor: 3,
    },
  ],
  sla: {
    month: '2026-10',
    targetAvailability: 0.995,
    budgetMinutes: 223,
    downtimeMinutes: 12,
    availability: 0.9992,
  },
  traffic: { windowMinutes: 5, requests: 40, serverErrors: 4, errorRate: 0.1, p95Ms: 812.4 },
};

describe('MonitoringBoard', () => {
  it('says so when nothing is open and nothing has been checked yet', async () => {
    stubApi({ '/api/platform/monitoring': { status: 200, body: QUIET } });
    renderWithProviders(<MonitoringBoard />);

    expect(await screen.findByText('No hay alertas abiertas.')).toBeDefined();
    expect(screen.getByText('Todavía no hay chequeos.')).toBeDefined();
    expect(screen.getByText('Sin datos')).toBeDefined();
  });

  it('lists the open alerts, the services, the month and the traffic', async () => {
    stubApi({ '/api/platform/monitoring': { status: 200, body: busy } });
    renderWithProviders(<MonitoringBoard />);

    const alerts = within(
      (await screen.findByRole('heading', { name: 'Alertas abiertas' })).closest('section')!,
    );
    expect(alerts.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('La API responde con muchos errores'),
      expect.stringContaining('La DGII no responde'),
    ]);
    expect(alerts.getByText('Crítica')).toBeDefined();
    expect(alerts.getByText('Aviso')).toBeDefined();

    const services = within(screen.getByRole('heading', { name: 'Servicios' }).closest('section')!);
    expect(services.getByText('Responde')).toBeDefined();
    expect(services.getByText('No responde')).toBeDefined();
    expect(services.getByText(/fallan los últimos 3 chequeos/)).toBeDefined();

    const sla = within(
      screen.getByRole('heading', { name: 'Disponibilidad de 2026-10' }).closest('section')!,
    );
    expect(sla.getByText('12 de 223 min permitidos')).toBeDefined();
    expect(sla.getByText('99,5 %')).toBeDefined();

    const traffic = within(
      screen.getByRole('heading', { name: /Tráfico de la API/ }).closest('section')!,
    );
    expect(traffic.getByText('40')).toBeDefined();
    expect(traffic.getByText('812 ms')).toBeDefined();

    const resolved = within(screen.getByRole('heading', { name: /Resueltas/ }).closest('section')!);
    expect(resolved.getByText('La disponibilidad del mes está en riesgo')).toBeDefined();
  });

  it('lists customers’ own affairs apart from the platform’s alerts', async () => {
    const customer = {
      ...busy.alerts[0]!,
      key: 'sequence:1:31',
      source: 'sequences' as const,
      title: 'Sin números e-NCF de tipo 31 para Alfa SRL',
    };
    stubApi({
      '/api/platform/monitoring': { status: 200, body: { ...QUIET, alerts: [customer] } },
    });
    renderWithProviders(<MonitoringBoard />);

    const customers = within(
      (
        await screen.findByRole('heading', {
          name: 'Clientes con secuencias o certificados por atender (1)',
        })
      ).closest('section')!,
    );
    expect(customers.getByText(customer.title)).toBeDefined();
    expect(screen.getByText('No hay alertas abiertas.')).toBeDefined();
  });

  it('reports a failure to load', async () => {
    stubApi({ '/api/platform/monitoring': { status: 500 } });
    renderWithProviders(<MonitoringBoard />);

    expect(await screen.findByRole('alert')).toBeDefined();
  });
});
