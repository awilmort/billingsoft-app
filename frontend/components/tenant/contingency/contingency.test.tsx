/** @vitest-environment jsdom */
import type { Contingency } from '@billingsoft/shared';
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { renderAsTenantPage } from '@/test/render';
import { ContingencyView } from './contingency-view';

afterEach(() => {
  vi.unstubAllGlobals();
});

const notified: Contingency = {
  id: 'c1',
  kind: 'notified',
  status: 'active',
  startedAt: '2026-10-20T04:00:00.000Z',
  reason: 'Falla eléctrica',
  dgiiReference: 'NOT-1',
  deadline: { kind: 'end', at: '2026-11-04T03:59:59.999Z', overdue: false },
};
const offline: Contingency = {
  id: 'c2',
  kind: 'offline_signing',
  status: 'ended',
  startedAt: '2026-10-21T04:00:00.000Z',
  endedAt: '2026-10-21T08:00:00.000Z',
  pendingDocuments: 2,
  deadline: { kind: 'transmit', at: '2026-10-24T08:00:00.000Z', overdue: true },
};
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('ContingencyView', () => {
  it('shows each period with its pending documents and a late deadline', async () => {
    stubApi({
      '/api/contingencies': { status: 200, body: { contingencies: [offline, notified] } },
    });
    renderAsTenantPage(<ContingencyView />);

    expect(await screen.findByText('2 comprobantes pendientes de enviar')).toBeDefined();
    expect(screen.getByText('Vencido')).toBeDefined();
    expect(screen.getByText(/Debe terminar a más tardar el/)).toBeDefined();
    // Offline signing is BillingSoft's own: nothing for the user to end.
    expect(
      screen.getAllByRole('button', { name: /Terminar contingencia|Marcar como/ }),
    ).toHaveLength(1);
  });

  it('declares a notified contingency, naming what is missing first, and ends it', async () => {
    const fetchMock = stubApi({
      '/api/contingencies': { status: 200, body: { contingencies: [notified] } },
      'POST /api/contingencies': { status: 201, body: { contingency: notified } },
      'POST /api/contingencies/c1/end': { status: 200, body: { contingency: notified } },
    });
    renderAsTenantPage(<ContingencyView />);

    await screen.findByText('Falla eléctrica'.replace(/^/, 'Motivo: '));
    fireEvent.click(screen.getByRole('button', { name: 'Declarar contingencia' }));
    expect(await screen.findByText('Ingrese una fecha válida.')).toBeDefined();
    expect(requestsMade(fetchMock)).not.toContain('POST /api/contingencies');

    change('Primer día', '2026-10-20');
    change('Referencia de la notificación a la DGII', 'NOT-1');
    change('Motivo', 'Falla eléctrica');
    fireEvent.click(screen.getByRole('button', { name: 'Declarar contingencia' }));
    await vi.waitFor(() => expect(requestsMade(fetchMock)).toContain('POST /api/contingencies'));
    expect(sentBody(fetchMock, requestsMade(fetchMock).indexOf('POST /api/contingencies'))).toEqual(
      {
        startedOn: '2026-10-20',
        reason: 'Falla eléctrica',
        dgiiReference: 'NOT-1',
      },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Terminar contingencia' }));
    await vi.waitFor(() =>
      expect(requestsMade(fetchMock)).toContain('POST /api/contingencies/c1/end'),
    );
  });
});
