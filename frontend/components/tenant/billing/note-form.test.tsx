/** @vitest-environment jsdom */
import type { DocumentDetail } from '@billingsoft/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { renderAsTenantPage } from '@/test/render';
import { NoteForm } from './note-form';

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }));

beforeEach(() => {
  router.push.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const type = (label: string, value: string, index = 0) =>
  fireEvent.change(screen.getAllByLabelText(label)[index]!, { target: { value } });

const ORIGINAL: DocumentDetail = {
  id: '0123456789abcdef0123456a',
  type: '31',
  encf: 'E310000000001',
  issuedOn: '2026-10-22',
  buyerName: 'Hotel Ejemplo, S.A.',
  buyerRnc: '101000002',
  total: '3540.00',
  status: 'accepted',
  createdAt: '2026-10-22T14:05:09.000Z',
  securityCode: 'Ab3x9Q',
  fileName: '131000001E310000000001.xml',
  submissions: [],
  incomeType: '02',
  lines: [
    {
      name: 'Suscripción mensual',
      kind: 'service',
      quantity: '1.00',
      unitPrice: '2500.00',
      tax: 'itbis18',
    },
    {
      name: 'Usuarios adicionales',
      kind: 'service',
      quantity: '2.00',
      unitPrice: '250.00',
      tax: 'itbis18',
      withholding: { itbis: '90.00' },
    },
  ],
  notes: [],
  creditable: '2360.00',
  adjustments: [],
  totals: { taxed: '3000.00', itbis: '540.00', total: '3540.00' },
};
const ORIGINAL_PATH = `/api/documents/${ORIGINAL.id}`;
const NOTE = { ...ORIGINAL, id: 'n1', type: '34' as const, encf: 'E340000000001' };

const submit = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Emitir y enviar a la DGII' }));

describe('NoteForm', () => {
  it('issues a credit note starting from the document’s lines, then opens it', async () => {
    const fetchMock = stubApi({
      [ORIGINAL_PATH]: { status: 200, body: { document: ORIGINAL } },
      [`POST ${ORIGINAL_PATH}/notes`]: { status: 201, body: { document: NOTE } },
    });
    renderAsTenantPage(<NoteForm documentId={ORIGINAL.id} type="34" />);

    expect(
      await screen.findByRole('heading', { name: 'Nota de crédito sobre E310000000001' }),
    ).toBeDefined();
    const creditable = screen.getByText('Disponible para acreditar').parentElement!;
    expect(within(creditable).getByText('DOP 2,360.00')).toBeDefined();
    expect(screen.getByText('Hotel Ejemplo, S.A.')).toBeDefined();
    expect(
      screen.getAllByLabelText('Descripción').map((input) => (input as HTMLInputElement).value),
    ).toEqual(['Suscripción mensual', 'Usuarios adicionales']);
    expect((screen.getByLabelText('Tipo de ingreso') as HTMLSelectElement).value).toBe('02');
    fireEvent.click(screen.getByRole('button', { name: 'Quitar la línea 1' }));
    type('Cantidad', '1');
    type('Explicación', 'Un usuario menos');
    submit();

    await vi.waitFor(() => expect(router.push).toHaveBeenCalledWith('/comprobantes/n1'));
    const index = requestsMade(fetchMock).indexOf(`POST ${ORIGINAL_PATH}/notes`);
    expect(sentBody(fetchMock, index)).toEqual({
      type: '34',
      modification: 'correctsAmounts',
      reason: 'Un usuario menos',
      incomeType: '02',
      payment: { type: 'cash' },
      pricesIncludeTax: false,
      adjustments: [],
      lines: [
        {
          name: 'Usuarios adicionales',
          kind: 'service',
          quantity: '1',
          unitPrice: '250.00',
          tax: 'itbis18',
          legalTip: false,
          withholding: { itbis: '90.00' },
        },
      ],
    });
  });

  it('starts a credit note as the document was: its tip, its prices and its discounts', async () => {
    const dinner: DocumentDetail = {
      ...ORIGINAL,
      pricesIncludeTax: true,
      lines: [
        {
          name: 'Parrillada',
          kind: 'good',
          quantity: '1.00',
          unitPrice: '590.00',
          tax: 'itbis18',
          legalTip: true,
        },
      ],
      adjustments: [
        {
          kind: 'discount',
          description: 'Cortesía',
          tax: 'itbis18',
          mode: 'percent',
          value: '10.00',
          amount: '50.00',
        },
      ],
    };
    const fetchMock = stubApi({
      [ORIGINAL_PATH]: { status: 200, body: { document: dinner } },
      [`POST ${ORIGINAL_PATH}/notes`]: { status: 201, body: { document: NOTE } },
    });
    renderAsTenantPage(<NoteForm documentId={ORIGINAL.id} type="34" />);

    await screen.findByLabelText('Motivo');
    expect((screen.getByLabelText('Concepto') as HTMLInputElement).value).toBe('Cortesía');
    expect(screen.getByLabelText('Precio unitario (con ITBIS)')).toBeDefined();
    expect(
      (
        screen.getByRole('checkbox', {
          name: /^Cobrar la propina legal \(10%\) en esta línea/,
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    submit();

    await vi.waitFor(() => expect(router.push).toHaveBeenCalled());
    const index = requestsMade(fetchMock).indexOf(`POST ${ORIGINAL_PATH}/notes`);
    expect(sentBody(fetchMock, index)).toMatchObject({
      pricesIncludeTax: true,
      adjustments: [{ kind: 'discount', description: 'Cortesía', mode: 'percent', value: '10.00' }],
      lines: [{ name: 'Parrillada', unitPrice: '590.00', legalTip: true }],
    });
  });

  it('starts a credit note with the discount and the surcharge each line had', async () => {
    const discounted: DocumentDetail = {
      ...ORIGINAL,
      lines: [
        {
          name: 'Suscripción mensual',
          kind: 'service',
          quantity: '1.00',
          unitPrice: '2500.00',
          tax: 'itbis18',
          discount: { mode: 'percent', value: '10.00' },
          surcharge: { mode: 'amount', value: '25.00' },
        },
      ],
    };
    const fetchMock = stubApi({
      [ORIGINAL_PATH]: { status: 200, body: { document: discounted } },
      [`POST ${ORIGINAL_PATH}/notes`]: { status: 201, body: { document: NOTE } },
    });
    renderAsTenantPage(<NoteForm documentId={ORIGINAL.id} type="34" />);

    await screen.findByLabelText('Motivo');
    expect((screen.getByLabelText('Valor del descuento') as HTMLInputElement).value).toBe('10.00');
    expect((screen.getByLabelText('Valor del recargo') as HTMLInputElement).value).toBe('25.00');
    type('Explicación', 'Corrección');
    submit();

    await vi.waitFor(() => expect(router.push).toHaveBeenCalled());
    const index = requestsMade(fetchMock).indexOf(`POST ${ORIGINAL_PATH}/notes`);
    expect(sentBody(fetchMock, index)).toMatchObject({
      lines: [
        {
          discount: { mode: 'percent', value: '10.00' },
          surcharge: { mode: 'amount', value: '25.00' },
        },
      ],
    });
  });

  it('issues a debit note starting from an empty line', async () => {
    const fetchMock = stubApi({
      [ORIGINAL_PATH]: { status: 200, body: { document: ORIGINAL } },
      [`POST ${ORIGINAL_PATH}/notes`]: {
        status: 201,
        body: { document: { ...NOTE, type: '33', encf: 'E330000000001' } },
      },
    });
    renderAsTenantPage(<NoteForm documentId={ORIGINAL.id} type="33" />);

    expect(
      await screen.findByRole('heading', { name: 'Nota de débito sobre E310000000001' }),
    ).toBeDefined();
    expect(screen.queryByText('Disponible para acreditar')).toBeNull();
    expect((screen.getByLabelText('Descripción') as HTMLInputElement).value).toBe('');
    type('Descripción', 'Intereses por mora');
    type('Precio unitario (sin ITBIS)', '150');
    type('Impuesto', 'exempt');
    submit();

    await vi.waitFor(() => expect(router.push).toHaveBeenCalled());
    const index = requestsMade(fetchMock).indexOf(`POST ${ORIGINAL_PATH}/notes`);
    expect(sentBody(fetchMock, index)).toMatchObject({
      type: '33',
      lines: [{ name: 'Intereses por mora', unitPrice: '150', tax: 'exempt' }],
    });
  });

  it('offers voiding the document only to those who may void', async () => {
    stubApi({ [ORIGINAL_PATH]: { status: 200, body: { document: ORIGINAL } } });
    const { unmount } = renderAsTenantPage(<NoteForm documentId={ORIGINAL.id} type="34" />);
    const reasons = async () =>
      within(await screen.findByLabelText('Motivo'))
        .getAllByRole('option')
        .map((option) => option.textContent);

    expect(await reasons()).toEqual([
      'Anula el comprobante',
      'Corrige texto del comprobante',
      'Corrige montos del comprobante',
    ]);
    unmount();

    renderAsTenantPage(<NoteForm documentId={ORIGINAL.id} type="34" />, [
      'billing.invoices.view',
      'billing.invoices.manage',
    ]);
    expect(await reasons()).toEqual([
      'Corrige texto del comprobante',
      'Corrige montos del comprobante',
    ]);
  });

  it('shows the API’s refusal of a credit beyond what is left', async () => {
    const refusal =
      'La nota acreditaría DOP 3,540.00, más de lo que queda por acreditar de este comprobante (DOP 2,360.00).';
    stubApi({
      [ORIGINAL_PATH]: { status: 200, body: { document: ORIGINAL } },
      [`POST ${ORIGINAL_PATH}/notes`]: {
        status: 400,
        body: {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Revise los datos ingresados.',
            fields: { lines: refusal },
          },
        },
      },
    });
    renderAsTenantPage(<NoteForm documentId={ORIGINAL.id} type="34" />);

    await screen.findByLabelText('Motivo');
    submit();

    expect(await screen.findByText(refusal)).toBeDefined();
    expect(router.push).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a document no note may modify',
      { status: 'signed' as const },
      'Este comprobante no admite notas: todavía no se ha enviado a la DGII, la DGII lo rechazó o su e-NCF fue anulado.',
    ],
    [
      'a document already credited in full',
      { creditable: '0.00' },
      'Este comprobante ya fue acreditado en su totalidad.',
    ],
  ])('says why it offers no form for %s', async (_case, change, message) => {
    stubApi({ [ORIGINAL_PATH]: { status: 200, body: { document: { ...ORIGINAL, ...change } } } });
    renderAsTenantPage(<NoteForm documentId={ORIGINAL.id} type="34" />);

    expect(await screen.findByText(message)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Emitir y enviar a la DGII' })).toBeNull();
  });

  describe('on a document in another currency', () => {
    const IN_EUROS: DocumentDetail = {
      ...ORIGINAL,
      otherCurrency: {
        code: 'EUR',
        rate: '65.1000',
        totals: { total: '54.38' },
        lines: [],
        adjustments: [],
      },
    };
    const PRICED = {
      lines: [{ ...ORIGINAL.lines[0]!, unitPrice: '38.40' }],
      adjustments: [],
    };

    async function issued(original: DocumentDetail, noteType: '33' | '34') {
      const fetchMock = stubApi({
        [ORIGINAL_PATH]: { status: 200, body: { document: original } },
        [`POST ${ORIGINAL_PATH}/notes`]: { status: 201, body: { document: NOTE } },
      });
      renderAsTenantPage(<NoteForm documentId={ORIGINAL.id} type={noteType} />);
      await screen.findByRole('heading', { name: /sobre E310000000001/ });
      return async () => {
        submit();
        await vi.waitFor(() => expect(router.push).toHaveBeenCalled());
        return sentBody(fetchMock, requestsMade(fetchMock).indexOf(`POST ${ORIGINAL_PATH}/notes`));
      };
    }

    it('credits it in that currency, at its rate, which are not asked', async () => {
      const send = await issued({ ...IN_EUROS, pricedInOtherCurrency: PRICED }, '34');

      expect(screen.queryByLabelText('Otra moneda')).toBeNull();
      expect(screen.getByText(/se escriben en EUR/)).toBeDefined();
      expect(await send()).toMatchObject({
        currency: { code: 'EUR', rate: '65.1000', amountsIn: 'currency' },
        lines: [{ unitPrice: '38.40' }],
      });
    });

    it('credits it from its pesos when its amounts are not exact in that currency', async () => {
      const send = await issued(IN_EUROS, '34');

      expect(screen.getByText(/se escriben en DOP/)).toBeDefined();
      expect(await send()).toMatchObject({
        currency: { code: 'EUR', rate: '65.1000', amountsIn: 'DOP' },
        lines: [{ unitPrice: '2500.00' }, { unitPrice: '250.00' }],
      });
    });

    it('starts a debit note in that currency, which can be changed', async () => {
      await issued(IN_EUROS, '33');

      expect((screen.getByLabelText('Otra moneda') as HTMLSelectElement).value).toBe('EUR');
      expect(screen.getByLabelText(/^Precio unitario .*en EUR$/)).toBeDefined();
    });
  });
});
