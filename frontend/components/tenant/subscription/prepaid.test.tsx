/** @vitest-environment jsdom */
import { planCatalog, type Subscription } from '@billingsoft/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { renderAsTenantPage } from '@/test/render';
import { SubscriptionNotice } from './subscription-notice';
import { SubscriptionView } from './subscription-view';

let query = '';
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(query),
  usePathname: () => '/',
}));
const goTo = vi.fn();
vi.mock('@/lib/navigate', () => ({ goTo: (url: string) => goTo(url) }));

beforeEach(() => {
  query = '';
  goTo.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const TRIAL: Subscription = {
  plan: 'pro',
  billingInterval: 'monthly',
  status: 'trial',
  prepaid: true,
  trialEndsAt: '2026-11-28T04:00:00.000Z',
  term: null,
  termsAccepted: true,
  priceChange: null,
  billedBy: 'billingsoft',
  charge: { price: 800, discountAmount: 0, total: 800 },
  recommendation: null,
  period: { start: '2026-11-13T04:00:00.000Z', end: '2026-12-13T04:00:00.000Z' },
  nextChargeOn: null,
  users: { used: 1, limit: 3 },
  transactions: {
    used: 0,
    included: 1000,
    extra: 0,
    overageUnitPrice: 2.4,
    overageAmount: 0,
    packs: 0,
  },
};
const PAID: Subscription = {
  ...TRIAL,
  status: 'active',
  trialEndsAt: undefined,
  term: {
    start: '2026-11-13T04:00:00.000Z',
    end: '2026-12-13T04:00:00.000Z',
    periodMonths: 1,
  },
};

const QUOTE = {
  plan: 'pro',
  billingInterval: 'monthly',
  quote: {
    lines: [
      { kind: 'plan', description: 'Suscripción BillingSoft — plan Pro (mensual)', amount: 800 },
      { kind: 'fee', description: 'Cargo por procesamiento de pago con tarjeta', amount: 90.84 },
    ],
    subtotal: 890.84,
    itbis: 160.35,
    total: 1051.19,
  },
  firstChargeOn: '2026-11-13',
  chargedNow: true,
  renewalDay: 13,
  priceChange: null,
};
const METHOD = { enabled: true, ineligible: null, mandate: null };

const show = (subscription: Subscription, routes: Parameters<typeof stubApi>[0] = {}) => {
  const fetchMock = stubApi({
    '/api/subscription': { status: 200, body: { subscription } },
    '/api/public/plans': { status: 200, body: planCatalog() },
    '/api/subscription/payment-method': { status: 200, body: METHOD },
    '/api/subscription/charges': {
      status: 200,
      body: { enabled: true, transferAvailable: false, charges: [] },
    },
    // Transfers are off here unless a test turns them on: the card is what these tests are about.
    '/api/subscription/transfer': {
      status: 200,
      body: { available: false, instructions: '', receiptPhone: '' },
    },
    ...routes,
  });
  renderAsTenantPage(<SubscriptionView />);
  return fetchMock;
};

describe('choosing how to pay', () => {
  const TRANSFER_ON = {
    '/api/subscription/transfer': {
      status: 200,
      body: {
        available: true,
        instructions: 'Banco Popular, cuenta 123456',
        receiptPhone: '809-555-0100',
      },
    },
    '/api/subscription/transfer/quote?plan=pro&billingInterval=monthly': {
      status: 200,
      body: {
        plan: 'pro',
        billingInterval: 'monthly',
        quote: {
          lines: [
            {
              kind: 'plan',
              description: 'Suscripción BillingSoft — plan Pro (mensual)',
              amount: 800,
            },
          ],
          subtotal: 800,
          itbis: 144,
          total: 944,
        },
      },
    },
    '/api/subscription/payment-method/quote?plan=pro&billingInterval=monthly': {
      status: 200,
      body: QUOTE,
    },
    'POST /api/subscription/transfer': {
      status: 201,
      body: { transfer: { status: 'pending', requestedAt: '2026-11-13T15:00:00.000Z' } },
    },
  };

  it('offers the card first and the transfer beside it, each saying what it means', async () => {
    show(TRIAL, TRANSFER_ON);

    fireEvent.click(await screen.findByRole('button', { name: 'Suscribirme a Pro' }));

    const dialog = await screen.findByRole('dialog');
    const card = await within(dialog).findByRole('radio', { name: /Tarjeta/ });
    const transfer = within(dialog).getByRole('radio', { name: /Transferencia bancaria/ });
    expect(card.getAttribute('aria-checked')).toBe('true');
    expect(transfer.getAttribute('aria-checked')).toBe('false');
    expect(within(dialog).getByText(/El procesador cobra una comisión/)).toBeDefined();
    expect(within(dialog).getByText(/Sin comisión/)).toBeDefined();
    // The card’s quote, with the processor’s fee the customer would pay.
    expect(
      await within(dialog).findByText('Cargo por procesamiento de pago con tarjeta'),
    ).toBeDefined();
  });

  it('shows the transfer without the card’s fee, where to send it and the receipt, and subscribes by it', async () => {
    const fetchMock = show(TRIAL, TRANSFER_ON);
    fireEvent.click(await screen.findByRole('button', { name: 'Suscribirme a Pro' }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.click(await within(dialog).findByRole('radio', { name: /Transferencia bancaria/ }));

    expect(await within(dialog).findByText('Banco Popular, cuenta 123456')).toBeDefined();
    expect(within(dialog).getByText(/al 809-555-0100/)).toBeDefined();
    expect(within(dialog).getByText('RD$944')).toBeDefined();
    expect(within(dialog).queryByText('Cargo por procesamiento de pago con tarjeta')).toBeNull();
    expect(within(dialog).getByText(/su cuenta se bloquea hasta que se confirme/)).toBeDefined();
    const sent = within(dialog).getByRole('button', { name: 'Ya transferí RD$944' });
    expect((sent as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(sent);

    expect(
      await within(dialog).findByText(/Mientras tanto, ya puede usar BillingSoft/),
    ).toBeDefined();
    const index = requestsMade(fetchMock).indexOf('POST /api/subscription/transfer');
    expect(sentBody(fetchMock, index)).toEqual({
      plan: 'pro',
      billingInterval: 'monthly',
      acceptTerms: true,
    });
    expect(goTo).not.toHaveBeenCalled();
  });

  it('goes straight to the transfer when cards are off, with no choice to make', async () => {
    show(TRIAL, {
      ...TRANSFER_ON,
      '/api/subscription/payment-method': {
        status: 200,
        body: { enabled: false, ineligible: null, mandate: null },
      },
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Suscribirme a Pro' }));

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Banco Popular, cuenta 123456')).toBeDefined();
    expect(within(dialog).queryByRole('radio')).toBeNull();
  });

  it('keeps a price change a card matter: it is confirmed by card, with no transfer on offer', async () => {
    show(
      {
        ...PAID,
        priceChange: {
          id: 'pc1',
          effectiveOn: '2026-12-20',
          currentTotal: 1051.19,
          newTotal: 1182.41,
          authorized: false,
        },
      },
      {
        ...TRANSFER_ON,
        '/api/subscription/payment-method/quote?plan=pro&billingInterval=monthly&priceChange=true':
          {
            status: 200,
            body: { ...QUOTE, chargedNow: false, priceChange: { effectiveOn: '2026-12-20' } },
          },
      },
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Revisar y confirmar' }));

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/No se le cobra nada hoy/)).toBeDefined();
    expect(within(dialog).queryByRole('radio')).toBeNull();
  });
});

describe('subscribing', () => {
  it('says first where the Organization stands, and offers every plan to subscribe to', async () => {
    show(TRIAL);

    expect(await screen.findByText('Está en su prueba gratuita')).toBeDefined();
    expect(
      screen.getByText(/BillingSoft deja de emitir comprobantes hasta que elija un plan/),
    ).toBeDefined();
    expect(screen.getByRole('button', { name: 'Suscribirme a Pro' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Suscribirme a Max' })).toBeDefined();
  });

  it('shows what it costs, line by line, before anything is charged, and needs the terms ticked', async () => {
    const fetchMock = show(TRIAL, {
      '/api/subscription/payment-method/quote?plan=pro&billingInterval=monthly': {
        status: 200,
        body: QUOTE,
      },
      'POST /api/subscription/payment-method/checkout': {
        status: 200,
        body: { url: 'https://pay.example/cs_1' },
      },
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Suscribirme a Pro' }));

    const dialog = await screen.findByRole('dialog');
    expect(
      await within(dialog).findByText('Cargo por procesamiento de pago con tarjeta'),
    ).toBeDefined();
    expect(within(dialog).getByText('RD$1,051.19')).toBeDefined();
    expect(within(dialog).getByText(/Se cobran RD\$1,051.19 hoy/)).toBeDefined();
    expect(within(dialog).getByText(/el día 13 de cada mes/)).toBeDefined();

    const pay = within(dialog).getByRole('button', { name: 'Pagar RD$1,051.19 con tarjeta' });
    expect((pay as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('checkbox'));
    expect((pay as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(pay);

    await waitFor(() => expect(goTo).toHaveBeenCalledWith('https://pay.example/cs_1'));
    const call = requestsMade(fetchMock).indexOf('POST /api/subscription/payment-method/checkout');
    expect(sentBody(fetchMock, call)).toEqual({
      plan: 'pro',
      billingInterval: 'monthly',
      acceptTerms: true,
    });
  });

  it('lets the terms be read in place, without leaving what was chosen', async () => {
    show(TRIAL, {
      '/api/subscription/payment-method/quote?plan=pro&billingInterval=monthly': {
        status: 200,
        body: QUOTE,
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Suscribirme a Pro' }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'Leer los términos y condiciones' }),
    );

    expect(await screen.findByText('Pago por adelantado y cobro recurrente')).toBeDefined();
    expect(screen.getByText('Cambios de precio')).toBeDefined();
  });

  it('says plainly that changing plan is charged in full today, with no proration', async () => {
    show(PAID, {
      '/api/subscription/payment-method/quote?plan=max&billingInterval=monthly': {
        status: 200,
        body: { ...QUOTE, plan: 'max' },
      },
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Cambiar a Max' }));

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/Cambiar de plan se cobra completo hoy/)).toBeDefined();
    expect(within(dialog).getByText(/No se prorratea/)).toBeDefined();
  });

  it('does not charge anything today when it confirms a new price: it says when the first charge is', async () => {
    show(
      {
        ...PAID,
        priceChange: {
          id: 'pc1',
          effectiveOn: '2026-12-20',
          currentTotal: 1051.19,
          newTotal: 1182.41,
          authorized: false,
        },
      },
      {
        '/api/subscription/payment-method/quote?plan=pro&billingInterval=monthly&priceChange=true':
          {
            status: 200,
            body: {
              ...QUOTE,
              firstChargeOn: '2026-12-13',
              chargedNow: false,
              priceChange: { effectiveOn: '2026-12-20' },
            },
          },
        'POST /api/subscription/payment-method/checkout': {
          status: 200,
          body: { url: 'https://pay.example/cs_2' },
        },
      },
    );

    expect(await screen.findByText('Cambia el precio de su plan')).toBeDefined();
    expect(screen.getByText(/pasa de RD\$1,051.19 a RD\$1,182.41/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Revisar y confirmar' }));

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/No se le cobra nada hoy/)).toBeDefined();
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar el nuevo precio' }));
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('https://pay.example/cs_2'));
  });

  it('thanks the Organization that already confirmed the new price, with nothing left to do', async () => {
    show({
      ...PAID,
      priceChange: {
        id: 'pc1',
        effectiveOn: '2026-12-20',
        currentTotal: 1051.19,
        newTotal: 1182.41,
        authorized: true,
      },
    });

    expect(await screen.findByText(/Confirmó el nuevo precio de RD\$1,182.41/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Revisar y confirmar' })).toBeNull();
  });

  it('asks for the terms before anything else when the Organization has not accepted this version', async () => {
    const fetchMock = show(
      { ...TRIAL, termsAccepted: false },
      { 'POST /api/subscription/terms': { status: 204 } },
    );

    expect(await screen.findByText('Acepte los términos y condiciones')).toBeDefined();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Aceptar' }));

    await waitFor(() => expect(requestsMade(fetchMock)).toContain('POST /api/subscription/terms'));
  });
});

describe('a locked Organization', () => {
  it('is told BillingSoft is paused, that its data is safe, and what to do', async () => {
    show({ ...TRIAL, status: 'locked', lockedReason: 'payment_required', trialEndsAt: undefined });

    const alert = await screen.findByText('BillingSoft está en pausa para su organización');
    expect(alert).toBeDefined();
    expect(screen.getByText(/Sus documentos y sus datos siguen disponibles/)).toBeDefined();
  });

  it('pays the plan it has selected, rather than being asked to choose one', async () => {
    show(
      {
        ...TRIAL,
        plan: 'max',
        status: 'locked',
        lockedReason: 'payment_required',
        trialEndsAt: undefined,
      },
      {
        '/api/subscription/payment-method/quote?plan=max&billingInterval=monthly': {
          status: 200,
          body: { ...QUOTE, plan: 'max' },
        },
      },
    );

    expect(await screen.findByText('Pague su plan o elija otro')).toBeDefined();
    expect(screen.queryByText('Elija su plan')).toBeNull();
    // Its own plan is payable, not "this is your plan"; another plan is still a choice.
    expect(screen.getByRole('button', { name: 'Suscribirme a Pro' })).toBeDefined();
    const pay = screen.getByRole('button', { name: 'Pagar el plan Max' });
    expect((pay as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(pay);
    expect(await screen.findByRole('heading', { name: 'Pagar el plan Max' })).toBeDefined();
  });

  it('can pay its plan again when the term it paid ended and was not renewed', async () => {
    show({ ...PAID, status: 'locked', lockedReason: 'payment_required' });

    const pay = await screen.findByRole('button', { name: 'Pagar el plan Pro' });
    expect((pay as HTMLButtonElement).disabled).toBe(false);
  });

  it('can subscribe again to the plan it cancelled once the term it paid ended', async () => {
    show({ ...PAID, status: 'locked', lockedReason: 'canceled' });

    const again = await screen.findByRole('button', { name: 'Suscribirme a Pro' });
    expect((again as HTMLButtonElement).disabled).toBe(false);
  });

  it('is told how long it can still issue when a renewal could not be charged', async () => {
    show({ ...PAID, status: 'grace', graceEndsAt: '2026-12-16T04:00:00.000Z' });

    expect(await screen.findByText('No pudimos cobrar su renovación')).toBeDefined();
    expect(screen.getByText(/Puede seguir emitiendo hasta el/)).toBeDefined();
  });

  it('is told its renewal is being processed, not that it failed, while the card is charged', async () => {
    show({
      ...PAID,
      status: 'grace',
      renewing: true,
      graceEndsAt: '2026-12-16T04:00:00.000Z',
    });

    expect(await screen.findByText('Su renovación se está procesando')).toBeDefined();
    expect(screen.getByText(/No tiene que hacer nada/)).toBeDefined();
    expect(screen.queryByText(/No pudimos cobrar su renovación/)).toBeNull();
  });
});

describe('an Organization whose plan costs nothing', () => {
  const FREE: Subscription = {
    ...TRIAL,
    plan: 'max',
    status: 'active',
    trialEndsAt: undefined,
    term: null,
    discount: { kind: 'percent', value: 100 },
    charge: { price: 1750, discountAmount: 1750, total: 0 },
  };

  it('is told it has nothing to pay, and is not asked to pay, subscribe or pick a plan', async () => {
    show(FREE);

    expect(await screen.findByText('Su suscripción está al día')).toBeDefined();
    expect(screen.getByText(/no tiene nada que pagar/)).toBeDefined();
    expect(screen.getByText(/Su plan no tiene costo y no se paga/)).toBeDefined();
    expect(screen.queryByText('Elija su plan')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Suscribirme|Pagar el plan|Cambiar a/ }),
    ).toBeNull();
    expect(screen.queryByText('Cobro automático con tarjeta')).toBeNull();
  });

  it('still buys more transactions: only the plan is free', async () => {
    show(FREE);

    expect(await screen.findByText('Su suscripción está al día')).toBeDefined();
    expect(screen.getByRole('button', { name: /Comprar/ })).toBeDefined();
  });
});

describe('an Organization whose discount stopped covering its plan', () => {
  it('is told it has a few days to pay, and pays the plan it has', async () => {
    show({
      ...TRIAL,
      plan: 'max',
      status: 'grace',
      graceEndsAt: '2026-11-16T04:00:00.000Z',
      trialEndsAt: undefined,
      term: null,
    });

    expect(await screen.findByText('Su plan ahora tiene costo')).toBeDefined();
    expect(screen.getAllByText(/ya no está cubierto por un descuento/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/No pudimos cobrar su renovación/)).toBeNull();
    expect(screen.getByText('Pague su plan o elija otro')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Pagar el plan Max' })).toBeDefined();
  });
});

describe('buying transactions', () => {
  const QUOTE_100 = {
    quantity: 100,
    unitPrice: 2.4,
    quote: {
      lines: [
        {
          kind: 'pack',
          description: '100 transacciones adicionales BillingSoft × RD$2.40',
          amount: 240,
        },
        { kind: 'fee', description: 'Cargo por procesamiento de pago con tarjeta', amount: 38.4 },
      ],
      subtotal: 278.4,
      itbis: 50.11,
      total: 328.51,
    },
  };

  it('shows what is left and what one costs, and buys after the quote and the terms', async () => {
    const fetchMock = show(
      { ...PAID, transactions: { ...PAID.transactions, packs: 40 } },
      {
        '/api/subscription/packs/quote?quantity=100': { status: 200, body: QUOTE_100 },
        'POST /api/subscription/packs': { status: 200, body: { url: 'https://pay.example/cs_9' } },
      },
    );

    expect(await screen.findByText('40 transacciones')).toBeDefined();
    expect(screen.getByText('RD$2.40')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Comprar transacciones' }));

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('RD$328.51')).toBeDefined();
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pagar RD$328.51' }));

    await waitFor(() => expect(goTo).toHaveBeenCalledWith('https://pay.example/cs_9'));
    const call = requestsMade(fetchMock).indexOf('POST /api/subscription/packs');
    expect(sentBody(fetchMock, call)).toEqual({ quantity: 100, acceptTerms: true });
  });

  it('refuses fewer than the smallest purchase', async () => {
    show(PAID);
    fireEvent.click(await screen.findByRole('button', { name: 'Comprar transacciones' }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.change(within(dialog).getByRole('spinbutton'), {
      target: { value: '5' },
    });

    expect(within(dialog).getByText(/Entre 20 y 10000 por compra/).className).toContain(
      'text-destructive',
    );
    expect(
      (within(dialog).getByRole('button', { name: 'Pagar' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('is offered first, with a warning, when the transactions are nearly gone', async () => {
    show({ ...PAID, transactions: { ...PAID.transactions, used: 920 } });

    expect(
      await screen.findByText(
        /Ha usado el 90 % de sus transacciones. Compre más para no dejar de emitir/,
      ),
    ).toBeDefined();
  });

  it('is not for an Organization that has not paid yet', async () => {
    show(TRIAL);

    expect(
      await screen.findByText(/Podrá comprar transacciones adicionales cuando se suscriba/),
    ).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Comprar transacciones' })).toBeNull();
  });

  it('waits for the processor’s confirmation when it comes back from paying', async () => {
    query = 'transacciones=ok&orden=ord_1';
    show(PAID, {
      '/api/subscription/packs/ord_1': { status: 200, body: { status: 'pending', quantity: 30 } },
    });

    expect(
      (await screen.findByText(/Confirmando su pago con el procesador/)).textContent,
    ).toContain('se acreditan en unos segundos');
  });

  it('says the transactions are credited once the purchase is paid, and stops waiting', async () => {
    query = 'transacciones=ok&orden=ord_1';
    show(PAID, {
      '/api/subscription/packs/ord_1': { status: 200, body: { status: 'paid', quantity: 30 } },
    });

    expect(await screen.findByText(/acreditamos 30 transacciones a su cuenta/)).toBeDefined();
    expect(screen.queryByText(/Confirmando su pago/)).toBeNull();
    expect(screen.queryByText(/Seguimos esperando/)).toBeNull();
  });
});

describe('the notice on every page', () => {
  const notice = (subscription: Subscription) => {
    stubApi({ '/api/subscription': { status: 200, body: { subscription } } });
    renderAsTenantPage(<SubscriptionNotice />);
  };

  it('says BillingSoft is locked, with the way to the subscription', async () => {
    notice({ ...TRIAL, status: 'locked', lockedReason: 'trial_ended' });

    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByText(/Su prueba gratuita terminó/)).toBeDefined();
    expect(screen.getByRole('link', { name: 'Ir a la suscripción' }).getAttribute('href')).toBe(
      '/suscripcion',
    );
  });

  it('says how long it can still issue after a failed renewal', async () => {
    notice({ ...PAID, status: 'grace', graceEndsAt: '2026-12-16T04:00:00.000Z' });

    expect(await screen.findByText(/Puede seguir emitiendo hasta el/)).toBeDefined();
  });

  it('warns at 80% and links to buying more', async () => {
    notice({ ...PAID, transactions: { ...PAID.transactions, used: 850 } });

    expect(await screen.findByText('Ha usado el 80 % de sus transacciones.')).toBeDefined();
    expect(screen.getByRole('link', { name: 'Comprar transacciones' })).toBeDefined();
  });

  it('says nothing to an Organization that is fine, or that is not charged by card', async () => {
    notice(PAID);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('does not say a renewal failed while its card is being charged, and still warns of the rest', async () => {
    notice({
      ...PAID,
      status: 'grace',
      renewing: true,
      transactions: { ...PAID.transactions, used: 850 },
    });

    expect(await screen.findByText('Ha usado el 80 % de sus transacciones.')).toBeDefined();
    expect(screen.queryByText(/No pudimos cobrar su renovación/)).toBeNull();
  });
});
