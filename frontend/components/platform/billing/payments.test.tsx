/** @vitest-environment jsdom */
import type { Payment } from '@billingsoft/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { BILLING_API, CHARGE, PAYMENT, pageOf } from './fixtures';
import { PaymentsTab } from './payments-tab';

afterEach(() => {
  vi.unstubAllGlobals();
});

const LIST = `${BILLING_API}/payments?page=1`;

const show = (payments: Payment[] = [PAYMENT], extra: Parameters<typeof stubApi>[0] = {}) => {
  const fetchMock = stubApi({ [LIST]: { status: 200, body: pageOf(payments) }, ...extra });
  renderWithProviders(<PaymentsTab />);
  return fetchMock;
};

const openActions = async () =>
  fireEvent.keyDown(await screen.findByRole('button', { name: 'Acciones del pago' }), {
    key: 'Enter',
  });

describe('the payments list', () => {
  it('lists each payment with its Organization, charge, method, reference, amount and e-CF', async () => {
    show();

    await screen.findByText('E310000000001');
    const row = within(screen.getAllByRole('row')[1]!);
    expect(row.getByText('Hotel Ejemplo SRL')).toBeDefined();
    expect(row.getByText('COB-000001')).toBeDefined();
    expect(row.getByText('Transferencia')).toBeDefined();
    expect(row.getByText('TRF-1')).toBeDefined();
    expect(row.getByText('RD$944')).toBeDefined();
    expect(row.getByText('E310000000001')).toBeDefined();
    expect(row.getByText('Aceptado')).toBeDefined();
  });

  it('says why a payment has no e-CF, and that it came from HandyPay when it did', async () => {
    show([
      {
        ...PAYMENT,
        ecf: undefined,
        ecfError: 'La organización emisora de BillingSoft no tiene un certificado digital vigente.',
        source: 'handypay',
      },
    ]);

    expect(await screen.findByText('Sin e-CF')).toBeDefined();
    expect(screen.getByText(/no tiene un certificado digital vigente/)).toBeDefined();
    expect(screen.getByText('HandyPay')).toBeDefined();
  });

  it('shows a reversed payment dimmed, with why and its credit note, and nothing to do with it', async () => {
    show([
      {
        ...PAYMENT,
        status: 'reversed',
        reversal: {
          at: '2026-11-06T12:00:00.000Z',
          reason: 'Transferencia devuelta',
          creditNote: { documentId: 'd2', encf: 'E340000000001', status: 'accepted' },
        },
      },
    ]);

    expect(await screen.findByText(/Revertido: Transferencia devuelta/)).toBeDefined();
    expect(screen.getByText(/Nota de crédito E340000000001/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Acciones del pago' })).toBeNull();
  });

  it('filters by status and to the payments that still need an e-CF', async () => {
    const fetchMock = show([PAYMENT], {
      [`${BILLING_API}/payments?status=recorded&page=1`]: { status: 200, body: pageOf([]) },
      [`${BILLING_API}/payments?status=recorded&ecf=missing&page=1`]: {
        status: 200,
        body: pageOf([]),
      },
    });
    await screen.findByText('E310000000001');

    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'recorded' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Solo sin e-CF' }));

    expect(await screen.findByText('Ningún pago coincide.')).toBeDefined();
    expect(requestsMade(fetchMock).at(-1)).toBe(
      `GET ${BILLING_API}/payments?status=recorded&ecf=missing&page=1`,
    );
  });
});

describe('what can be done with a payment', () => {
  it('opens its e-CF as a PDF, downloads the XML, and emails it', async () => {
    const fetchMock = show([PAYMENT], {
      [`POST ${BILLING_API}/payments/p1/ecf/email`]: {
        status: 200,
        body: { payment: PAYMENT, charge: CHARGE },
      },
    });
    await openActions();

    const pdf = await screen.findByRole('menuitem', { name: 'Ver PDF' });
    expect(pdf.getAttribute('href')).toBe('/api/platform/billing/payments/p1/ecf/pdf');
    expect(pdf.getAttribute('target')).toBe('_blank');
    expect(screen.getByRole('menuitem', { name: 'Descargar XML' }).getAttribute('href')).toBe(
      '/api/platform/billing/payments/p1/ecf/xml',
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Enviar e-CF por correo' }));

    expect(await screen.findByText('e-CF enviado a la organización.')).toBeDefined();
    expect(requestsMade(fetchMock)).toContain(`POST ${BILLING_API}/payments/p1/ecf/email`);
  });

  it('issues the e-CF of a payment that has none, and says which', async () => {
    const issued = {
      ...PAYMENT,
      ecf: { documentId: 'd9', encf: 'E310000000009', status: 'in_process' },
    };
    const fetchMock = show([{ ...PAYMENT, ecf: undefined, ecfError: 'Sin certificado' }], {
      [`POST ${BILLING_API}/payments/p1/ecf`]: {
        status: 200,
        body: { payment: issued, charge: CHARGE },
      },
    });
    await openActions();

    expect(screen.queryByRole('menuitem', { name: 'Ver PDF' })).toBeNull();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Emitir e-CF' }));

    expect(await screen.findByText('e-CF E310000000009 emitido.')).toBeDefined();
    expect(requestsMade(fetchMock)).toContain(`POST ${BILLING_API}/payments/p1/ecf`);
  });

  it('says the e-CF could not be issued when it still cannot', async () => {
    show([{ ...PAYMENT, ecf: undefined }], {
      [`POST ${BILLING_API}/payments/p1/ecf`]: {
        status: 200,
        body: {
          payment: { ...PAYMENT, ecf: undefined, ecfError: 'Sin certificado vigente' },
          charge: CHARGE,
        },
      },
    });
    await openActions();

    fireEvent.click(await screen.findByRole('menuitem', { name: 'Emitir e-CF' }));

    expect((await screen.findByRole('alert')).textContent).toContain('Sin certificado vigente');
  });

  it('offers to issue the e-CF again when DGII rejected it, and not when it did not', async () => {
    show([{ ...PAYMENT, ecf: { ...PAYMENT.ecf!, status: 'rejected' } }]);
    await openActions();
    expect(await screen.findByRole('menuitem', { name: 'Emitir el e-CF de nuevo' })).toBeDefined();
  });

  it('shows DGII’s reason when it rejected the e-CF, so no one has to dig for it', async () => {
    show([
      {
        ...PAYMENT,
        ecf: {
          ...PAYMENT.ecf!,
          status: 'rejected',
          messages: [
            { code: '1209', message: 'El RNC Emisor 131918794, no tiene una postulación activa.' },
          ],
        },
      },
    ]);

    expect(await screen.findByText(/1209: El RNC Emisor 131918794/)).toBeDefined();
  });

  it('asks again while DGII has not answered, and shows its verdict without a reload', async () => {
    let answered = false;
    stubApi({
      [LIST]: () => ({
        status: 200,
        body: pageOf([
          { ...PAYMENT, ecf: { ...PAYMENT.ecf!, status: answered ? 'accepted' : 'in_process' } },
        ]),
      }),
    });
    renderWithProviders(<PaymentsTab />);
    expect(await screen.findByText('En proceso')).toBeDefined();

    answered = true;

    expect(await screen.findByText('Aceptado', {}, { timeout: 7_000 })).toBeDefined();
    expect(screen.queryByText('En proceso')).toBeNull();
  }, 12_000);

  it('does not offer to issue an e-CF that is already in force', async () => {
    show();
    await openActions();

    await screen.findByRole('menuitem', { name: 'Ver PDF' });
    expect(screen.queryByRole('menuitem', { name: /Emitir/ })).toBeNull();
  });

  it('shows the API’s refusal, such as an e-CF DGII has not taken yet', async () => {
    show([PAYMENT], {
      [`POST ${BILLING_API}/payments/p1/ecf/email`]: {
        status: 409,
        body: {
          error: {
            code: 'CONFLICT',
            message: 'No se pudo enviar: el e-CF aún no está aceptado por la DGII.',
          },
        },
      },
    });
    await openActions();

    fireEvent.click(await screen.findByRole('menuitem', { name: 'Enviar e-CF por correo' }));

    expect((await screen.findByRole('alert')).textContent).toContain('aún no está aceptado');
  });
});

describe('reversing a payment', () => {
  const openReverse = async (payment: Payment, extra: Parameters<typeof stubApi>[0] = {}) => {
    const fetchMock = show([payment], extra);
    await openActions();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Revertir pago' }));
    return { fetchMock, dialog: await screen.findByRole('dialog') };
  };

  it('says it cancels the e-CF with a credit note, when there is an e-CF to cancel', async () => {
    const { dialog } = await openReverse(PAYMENT);

    expect(
      within(dialog).getByText(/una nota de crédito \(E34\) cancela el e-CF emitido/),
    ).toBeDefined();
  });

  it('says only that the charge is payable again, when there is no e-CF in force', async () => {
    const { dialog } = await openReverse({ ...PAYMENT, ecf: undefined });

    expect(within(dialog).getByText('El cobro vuelve a quedar por cobrar.')).toBeDefined();
    expect(within(dialog).queryByText(/nota de crédito/)).toBeNull();
  });

  it('needs a reason, sends it, and says the payment was reversed', async () => {
    const { fetchMock, dialog } = await openReverse(PAYMENT, {
      [`POST ${BILLING_API}/payments/p1/reverse`]: {
        status: 200,
        body: { payment: { ...PAYMENT, status: 'reversed' }, charge: CHARGE },
      },
    });
    const submit = within(dialog).getByRole('button', {
      name: 'Revertir pago',
    }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.change(within(dialog).getByLabelText('Motivo'), {
      target: { value: 'Transferencia devuelta' },
    });
    fireEvent.click(submit);

    expect(await screen.findByText('Pago revertido.')).toBeDefined();
    const index = requestsMade(fetchMock).indexOf(`POST ${BILLING_API}/payments/p1/reverse`);
    expect(sentBody(fetchMock, index)).toEqual({ reason: 'Transferencia devuelta' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps the dialog open with the API’s refusal when the reversal is refused', async () => {
    const { dialog } = await openReverse(PAYMENT, {
      [`POST ${BILLING_API}/payments/p1/reverse`]: {
        status: 409,
        body: {
          error: {
            code: 'CONFLICT',
            message:
              'El e-CF de este pago aún no se ha enviado a la DGII (o está anulado): no se puede revertir todavía.',
          },
        },
      },
    });
    fireEvent.change(within(dialog).getByLabelText('Motivo'), {
      target: { value: 'Cobrado de más' },
    });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Revertir pago' }));

    expect(await within(dialog).findByText(/no se puede revertir todavía/)).toBeDefined();
  });
});
