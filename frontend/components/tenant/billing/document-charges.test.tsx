/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { renderAsTenantPage } from '@/test/render';
import { InvoiceForm } from './invoice-form';

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }));

beforeEach(() => {
  router.push.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const type = (label: string | RegExp, value: string, index = 0) =>
  fireEvent.change(screen.getAllByLabelText(label)[index]!, { target: { value } });
/** The checkbox whose label starts with `label` (a label may go on with a hint). */
const checkbox = (label: string) =>
  screen.getByRole('checkbox', {
    name: new RegExp(`^${label.replace(/[()%]/g, '\\$&')}`),
  }) as HTMLInputElement;
const check = (label: string) => fireEvent.click(checkbox(label));
const LINE_TIP = 'Cobrar la propina legal (10%) en esta línea';
const ALL_TIPS = 'Cobrar la propina legal (10%) en todas las líneas';

const CUSTOMERS = {
  status: 200,
  body: { customers: [], page: 1, pageSize: 25, total: 0 },
};
const PREVIEW = {
  status: 200,
  body: {
    preview: {
      lines: [{ amount: '1000.00' }],
      adjustments: [
        { kind: 'discount', description: 'Cortesía', tax: 'itbis18', amount: '100.00' },
      ],
      totals: { taxed: '900.00', itbis: '162.00', legalTip: '90.00', total: '1152.00' },
    },
  },
};
const COURTESY = {
  kind: 'discount' as const,
  description: 'Cortesía de la casa',
  tax: 'itbis18' as const,
  mode: 'percent' as const,
  value: '10',
};

/** The form of a consumer invoice (32), the restaurant's ticket, with a priced line. */
function consumerInvoice(defaults?: Parameters<typeof renderAsTenantPage>[2]) {
  const fetchMock = stubApi({
    '/api/customers?page=1&status=active': CUSTOMERS,
    'POST /api/invoices/preview': PREVIEW,
    'POST /api/invoices': { status: 500 },
  });
  renderAsTenantPage(<InvoiceForm />, undefined, defaults);
  type('Tipo de comprobante', '32');
  type('Descripción', 'Parrillada');
  type(/^Precio unitario/, '1000');
  return fetchMock;
}

describe('the charges of an invoice', () => {
  it('start off: no tip, prices without ITBIS, no discounts', () => {
    consumerInvoice();

    expect(checkbox(ALL_TIPS).checked).toBe(false);
    expect(checkbox(LINE_TIP).checked).toBe(false);
    expect(checkbox('Los precios incluyen ITBIS').checked).toBe(false);
    expect(screen.queryByText('Descuento o cargo 1')).toBeNull();
  });

  it('start from what the Organization set: the tip on, prices with ITBIS', () => {
    consumerInvoice({ legalTip: true, pricesIncludeTax: true });

    expect(checkbox(LINE_TIP).checked).toBe(true);
    expect(checkbox(ALL_TIPS).checked).toBe(true);
    expect(checkbox('Los precios incluyen ITBIS').checked).toBe(true);
    expect(screen.getByLabelText('Precio unitario (con ITBIS)')).toBeDefined();
  });

  it('charge the tip on every line at once, or on one line only', () => {
    consumerInvoice();
    fireEvent.click(screen.getByRole('button', { name: 'Agregar línea' }));
    const lineTips = () => screen.getAllByRole('checkbox', { name: LINE_TIP });

    check(ALL_TIPS);
    expect(lineTips().map((tip) => (tip as HTMLInputElement).checked)).toEqual([true, true]);

    fireEvent.click(lineTips()[1]!);
    expect(lineTips().map((tip) => (tip as HTMLInputElement).checked)).toEqual([true, false]);
    expect(checkbox(ALL_TIPS).checked).toBe(false);
  });

  it('send what was chosen: the tip per line, the ITBIS-inclusive prices and the discounts', async () => {
    const fetchMock = consumerInvoice({ fees: [COURTESY] });
    check(ALL_TIPS);
    check('Los precios incluyen ITBIS');
    type('Agregar uno guardado', '0');
    expect((screen.getByLabelText('Concepto') as HTMLInputElement).value).toBe(
      'Cortesía de la casa',
    );
    type('Valor', '15');
    fireEvent.click(screen.getByRole('button', { name: 'Emitir y enviar a la DGII' }));

    await vi.waitFor(() => expect(requestsMade(fetchMock)).toContain('POST /api/invoices'));
    const index = requestsMade(fetchMock).indexOf('POST /api/invoices');
    expect(sentBody(fetchMock, index)).toEqual({
      type: '32',
      incomeType: '01',
      payment: { type: 'cash' },
      pricesIncludeTax: true,
      adjustments: [{ ...COURTESY, value: '15' }],
      lines: [
        {
          name: 'Parrillada',
          kind: 'service',
          quantity: '1',
          unitPrice: '1000',
          tax: 'itbis18',
          legalTip: true,
        },
      ],
    });
  });

  it('send the discount and the surcharge of a line, and nothing for the one left blank', async () => {
    const fetchMock = consumerInvoice();
    type('Descuento de la línea', 'amount');
    type('Valor del descuento', '50');
    type('Valor del recargo', '5');
    fireEvent.click(screen.getByRole('button', { name: 'Emitir y enviar a la DGII' }));

    await vi.waitFor(() => expect(requestsMade(fetchMock)).toContain('POST /api/invoices'));
    const index = requestsMade(fetchMock).indexOf('POST /api/invoices');
    expect(sentBody(fetchMock, index)).toMatchObject({
      lines: [
        {
          name: 'Parrillada',
          unitPrice: '1000',
          discount: { mode: 'amount', value: '50' },
          surcharge: { mode: 'percent', value: '5' },
        },
      ],
    });
  });

  it('send no discount for a line whose value was left blank', async () => {
    const fetchMock = consumerInvoice();
    type('Descuento de la línea', 'amount');
    fireEvent.click(screen.getByRole('button', { name: 'Emitir y enviar a la DGII' }));

    await vi.waitFor(() => expect(requestsMade(fetchMock)).toContain('POST /api/invoices'));
    const index = requestsMade(fetchMock).indexOf('POST /api/invoices');
    const [line] = (sentBody(fetchMock, index) as { lines: object[] }).lines;
    expect(line).not.toHaveProperty('discount');
    expect(line).not.toHaveProperty('surcharge');
  });

  it('refuse a line discount over the line, saying so, and send nothing', async () => {
    const fetchMock = consumerInvoice();
    type('Valor del descuento', '150');
    fireEvent.click(screen.getByRole('button', { name: 'Emitir y enviar a la DGII' }));

    expect(await screen.findByText('El porcentaje no puede pasar de 100%.')).toBeDefined();
    expect(requestsMade(fetchMock)).not.toContain('POST /api/invoices');
  });

  it('add a discount that is typed, and take it away', () => {
    consumerInvoice();

    fireEvent.click(screen.getByRole('button', { name: 'Agregar descuento o cargo' }));
    expect(screen.getByText('Descuento o cargo 1')).toBeDefined();
    type('Tipo', 'surcharge');
    type('Concepto', 'Empaque');
    fireEvent.click(screen.getByRole('button', { name: 'Quitar el descuento o cargo 1' }));

    expect(screen.queryByText('Descuento o cargo 1')).toBeNull();
  });

  it('offer the saved fees only when the Organization has some', () => {
    consumerInvoice();
    expect(screen.queryByLabelText('Agregar uno guardado')).toBeNull();
    cleanup();

    consumerInvoice({ fees: [COURTESY] });
    expect(
      within(screen.getByLabelText('Agregar uno guardado')).getByRole('option', {
        name: 'Descuento: Cortesía de la casa',
      }),
    ).toBeDefined();
  });

  it('are hidden where the type admits none', () => {
    consumerInvoice({ legalTip: true, pricesIncludeTax: true });
    // Minor expenses (43) carry no tip, no ITBIS-inclusive prices and no discounts.
    type('Tipo de comprobante', '43');

    expect(screen.queryByText('Precios, propina y cargos')).toBeNull();
    expect(screen.queryByRole('checkbox', { name: LINE_TIP })).toBeNull();
    expect(screen.queryByLabelText('Valor del descuento')).toBeNull();
    type('Tipo de comprobante', '32');
    expect(screen.getByLabelText('Valor del descuento')).toBeDefined();
    expect(screen.getByText('Precios, propina y cargos')).toBeDefined();
  });
});

describe('the total of an invoice', () => {
  it('is what the API says issuing it would state, while the form is filled in', async () => {
    const fetchMock = consumerInvoice({ legalTip: true });

    expect(screen.getByText('Total del comprobante')).toBeDefined();
    expect(await screen.findByText('DOP 1,152.00')).toBeDefined();
    const shown = screen.getByText('Total ITBIS').parentElement!;
    expect(within(shown).getByText('162.00')).toBeDefined();
    const tip = screen.getByText('Propina legal (10%)').parentElement!;
    expect(within(tip).getByText('90.00')).toBeDefined();
    expect(screen.getByText('Descuento: Cortesía')).toBeDefined();
    const index = requestsMade(fetchMock).indexOf('POST /api/invoices/preview');
    expect(sentBody(fetchMock, index)).toMatchObject({
      type: '32',
      lines: [{ unitPrice: '1000', legalTip: true }],
    });
  });

  it('asks nothing until the form is complete, and says so', async () => {
    const fetchMock = stubApi({ '/api/customers?page=1&status=active': CUSTOMERS });
    renderAsTenantPage(<InvoiceForm />);

    expect(screen.getByText('Complete los datos para ver el total.')).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(requestsMade(fetchMock)).not.toContain('POST /api/invoices/preview');
  });

  it('says why the API cannot state it, instead of a stale total', async () => {
    stubApi({
      '/api/customers?page=1&status=active': CUSTOMERS,
      'POST /api/invoices/preview': {
        status: 400,
        body: {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'El comprobante no cumple los requisitos de la DGII.',
          },
        },
      },
    });
    renderAsTenantPage(<InvoiceForm />);
    type('Tipo de comprobante', '32');
    type('Descripción', 'Parrillada');
    type(/^Precio unitario/, '1000');

    expect((await screen.findByRole('alert')).textContent).toBe(
      'El comprobante no cumple los requisitos de la DGII.',
    );
  });
});

describe('the other currency of an invoice', () => {
  const USD_PREVIEW = {
    status: 200,
    body: {
      preview: {
        ...PREVIEW.body.preview,
        otherCurrency: {
          code: 'USD',
          rate: '58.5000',
          totals: { taxed: '15.38', total: '19.69' },
          lines: [{ unitPrice: '17.09', amount: '17.09' }],
          adjustments: [{ amount: '1.71' }],
        },
      },
    },
  };

  it('is off until chosen, then previewed beside the pesos and sent with its rate', async () => {
    const fetchMock = stubApi({
      '/api/customers?page=1&status=active': CUSTOMERS,
      'POST /api/invoices/preview': USD_PREVIEW,
      'POST /api/invoices': { status: 500 },
    });
    renderAsTenantPage(<InvoiceForm />);
    type('Tipo de comprobante', '32');
    type('Descripción', 'Parrillada');
    type(/^Precio unitario/, '1000');

    type('Otra moneda', 'USD');
    type(/^Tasa de cambio/, '58.5000');

    expect(await screen.findByText('USD 19.69')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Emitir y enviar a la DGII' }));
    await vi.waitFor(() => expect(requestsMade(fetchMock)).toContain('POST /api/invoices'));
    const index = requestsMade(fetchMock).indexOf('POST /api/invoices');
    expect(sentBody(fetchMock, index)).toMatchObject({
      currency: { code: 'USD', rate: '58.5000', amountsIn: 'currency' },
      lines: [{ unitPrice: '1000' }],
    });
  });

  it('asks for prices in the chosen currency, or in pesos if the user prefers', () => {
    consumerInvoice();
    expect(screen.getByLabelText('Precio unitario (sin ITBIS)')).toBeDefined();

    type('Otra moneda', 'USD');
    expect(screen.getByLabelText('Precio unitario (sin ITBIS), en USD')).toBeDefined();

    type('Los montos se escriben en', 'DOP');
    expect(screen.getByLabelText('Precio unitario (sin ITBIS), en DOP')).toBeDefined();
  });

  it('does not offer a saved fee of fixed pesos while amounts are typed in the currency', () => {
    consumerInvoice({ fees: [{ ...COURTESY, mode: 'amount', value: '50' }, COURTESY] });
    const offered = () => screen.getByLabelText('Agregar uno guardado').querySelectorAll('option');
    expect(offered()).toHaveLength(3);

    type('Otra moneda', 'USD');

    expect(offered()).toHaveLength(2);
  });

  it('is not sent after going back to pesos', async () => {
    const fetchMock = consumerInvoice();

    type('Otra moneda', 'USD');
    type(/^Tasa de cambio/, '58.5000');
    type('Otra moneda', '');
    fireEvent.click(screen.getByRole('button', { name: 'Emitir y enviar a la DGII' }));

    await vi.waitFor(() => expect(requestsMade(fetchMock)).toContain('POST /api/invoices'));
    const index = requestsMade(fetchMock).indexOf('POST /api/invoices');
    expect(sentBody(fetchMock, index)).not.toHaveProperty('currency');
  });
});
