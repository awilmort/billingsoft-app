import {
  apiErrorBodySchema,
  customerResponseSchema,
  documentPreviewResponseSchema,
  documentResponseSchema,
  INVOICE_TYPES,
  issueDocumentResponseSchema,
  type CustomerRequest,
  type EcfType,
  type IssueInvoiceRequest,
  type InvoiceType,
} from '@billingsoft/shared';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { billingOrganization, billingTestApp, HOTEL } from '../../../test/billing';
import type { TestP12 } from '../../../test/certificates';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { dgiiXsdErrors } from '../../../test/dgiiXsd';
import { SAMPLE_DRAFTS } from '../../../test/ecfInvoices';
import type { FakeDgii } from '../../../test/fakeDgii';
import { ORGANIZATION_ADDRESS } from '../../../test/fixtures';
import { pdfPages } from '../../../test/pdfText';
import { verifiesXmlSignature } from '../../../test/xmlSignature';
import { runWithTenant } from '../../tenancy/tenantContext';
import { Organization } from '../organizations/organization.model';
import { Sequence } from '../sequences/sequence.model';
import { EcfDocument } from './ecfDocument.model';

useTestDatabase();

const RNC = '131000001';

let context: ReturnType<typeof billingTestApp>;
let app: Express;
let dgii: FakeDgii;
let organizationId: Types.ObjectId;
let certificate: TestP12;
let user: DashboardUser;
let customerId: string;

beforeEach(async () => {
  context = billingTestApp();
  ({ app, dgii } = context);
  ({
    organizationId,
    certificate,
    admin: user,
    customerId,
  } = await billingOrganization(context, RNC));
});

const subscription = (changes: Partial<IssueInvoiceRequest> = {}): IssueInvoiceRequest => ({
  type: '31',
  customerId,
  incomeType: '01',
  payment: { type: 'credit', dueOn: '2026-11-21' },
  lines: [
    {
      name: 'Suscripción mensual BillingSoft',
      kind: 'service',
      quantity: '1',
      unitPrice: '2500',
      tax: 'itbis18',
    },
  ],
  ...changes,
});

const issue = (changes?: Partial<IssueInvoiceRequest>, as = user) =>
  as.post('/invoices', subscription(changes));

/** A new customer of the Organization; its id. */
const newCustomer = async (customer: CustomerRequest) =>
  customerResponseSchema.parse((await user.post('/customers', customer)).body).customer.id;

const stored = () => runWithTenant(organizationId, () => EcfDocument.find().lean());
const nextNumber = async (documentType: EcfType) =>
  (await runWithTenant(organizationId, () => Sequence.findOne({ documentType })))!.next;

describe('POST /api/invoices', () => {
  it('issues a credit-fiscal invoice to a customer, signs it and sends it to DGII', async () => {
    const res = await issue();

    expect(res.status).toBe(201);
    const { document, dgiiError } = issueDocumentResponseSchema.parse(res.body);
    expect(dgiiError).toBeUndefined();
    expect(document).toMatchObject({
      type: '31',
      encf: 'E310000000001',
      issuedOn: '2026-10-22',
      buyerName: 'Hotel Ejemplo, S.A.',
      buyerRnc: '101000002',
      total: '2950.00',
      status: 'in_process',
      fileName: `${RNC}E310000000001.xml`,
      submissions: [{ route: 'ecf', status: 'in_process', messages: [] }],
      incomeType: '01',
      lines: [
        {
          name: 'Suscripción mensual BillingSoft',
          kind: 'service',
          quantity: '1.00',
          unitPrice: '2500.00',
          tax: 'itbis18',
        },
      ],
      notes: [],
      creditable: '2950.00',
    });
    expect(document.submissions[0]!.trackId).toBeTruthy();

    const [sent] = dgii.callsTo('recepcion');
    const [kept] = await stored();
    expect(sent!.xml).toBe(kept!.xml);
    expect(String(kept!.customerId)).toBe(customerId);
    expect(kept!.xml).toContain(`<DireccionEmisor>${ORGANIZATION_ADDRESS}</DireccionEmisor>`);
    expect(kept!.xml).toContain('<CorreoComprador>cuentas@hotel.example</CorreoComprador>');
    expect(kept!.xml).toContain('<FechaLimitePago>21-11-2026</FechaLimitePago>');
    expect(await dgiiXsdErrors('31', kept!.xml, { signed: true })).toEqual([]);
    expect(verifiesXmlSignature(kept!.xml, certificate.certificateDer)).toBe(true);
  });

  it('sends a consumer invoice under DOP 250,000 as its summary, accepted on receipt', async () => {
    const { document } = issueDocumentResponseSchema.parse((await issue({ type: '32' })).body);

    expect(document).toMatchObject({
      encf: 'E320000000001',
      status: 'accepted',
      submissions: [{ route: 'rfce', status: 'accepted' }],
    });
  });

  it('issues an anonymous consumer invoice under DOP 250,000, with an empty buyer section', async () => {
    const res = await issue({ type: '32', customerId: undefined });

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const { document } = issueDocumentResponseSchema.parse(res.body);
    expect(document).toMatchObject({ type: '32', status: 'accepted' });
    expect([document.buyerName, document.buyerRnc, document.buyerForeignId]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    const [kept] = await stored();
    expect(kept!.customerId).toBeUndefined();
    expect(kept!.xml).toContain('<Comprador></Comprador>');
    expect(await dgiiXsdErrors('32', kept!.xml, { signed: true })).toEqual([]);
    const [summary] = dgii.callsTo('recepcionfc');
    expect(summary!.xml).toContain('<Comprador></Comprador>');
    expect(await dgiiXsdErrors('RFCE', summary!.xml!, { signed: true })).toEqual([]);
  });

  it('requires a consumer invoice from DOP 250,000 to name an identified customer', async () => {
    const lines = [{ ...subscription().lines[0]!, unitPrice: '250000' }];

    const anonymous = await issue({ type: '32', customerId: undefined, lines });
    expect(anonymous.status).toBe(400);
    expect(apiErrorBodySchema.parse(anonymous.body).error.fields?.customerId).toContain(
      'debe identificar al cliente',
    );

    const unidentified = await newCustomer({ name: 'Ana Pérez' });
    const res = await issue({ type: '32', customerId: unidentified, lines });
    expect(res.status).toBe(400);
    expect(apiErrorBodySchema.parse(res.body).error.fields?.customerId).toContain(
      'debe identificar al cliente',
    );

    expect((await issue({ type: '32', lines })).status).toBe(201);
  });

  it('still requires a credit-fiscal invoice to name a customer', async () => {
    const res = await issue({ customerId: undefined });

    expect(res.status).toBe(400);
  });

  // DGII's samples of each type (test/ecfInvoices.ts), issued as the dashboard's form sends them.
  it.each(INVOICE_TYPES.filter((type) => type !== '32'))(
    'issues a type %s with the fields its rules require, and sends it to DGII in full',
    async (type: InvoiceType) => {
      const sample = SAMPLE_DRAFTS[type];
      const { buyer } = sample;
      // The sample buyer of a 31 is the Organization's first customer.
      const buyerId =
        buyer?.rnc === HOTEL.rnc
          ? customerId
          : buyer &&
            (await newCustomer({
              name: buyer.razonSocial!,
              rnc: buyer.rnc,
              foreignId: buyer.foreignId,
            }));

      const res = await user.post('/invoices', {
        type,
        customerId: buyerId,
        incomeType: sample.incomeType,
        payment: { type: 'cash' },
        lines: sample.lines.map(({ name, kind, quantity, unitPrice, tax, withholding }) => ({
          name,
          kind,
          quantity,
          unitPrice,
          tax,
          withholding,
        })),
      });

      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const { document } = issueDocumentResponseSchema.parse(res.body);
      expect(document).toMatchObject({
        type,
        encf: `E${type}0000000001`,
        status: 'in_process',
        submissions: [{ route: 'ecf', status: 'in_process' }],
      });
      expect([document.buyerName, document.buyerRnc, document.buyerForeignId]).toEqual([
        buyer?.razonSocial,
        buyer?.rnc,
        buyer?.foreignId,
      ]);
      expect(document.lines.map((line) => !!line.withholding)).toEqual(
        sample.lines.map((line) => !!line.withholding),
      );
      const [kept] = await stored();
      expect(dgii.callsTo('recepcion').map((call) => call.xml)).toEqual([kept!.xml]);
      expect(await dgiiXsdErrors(type, kept!.xml, { signed: true })).toEqual([]);
    },
  );

  it('issues a payment abroad without a customer, and to one only what its type admits', async () => {
    const abroad = {
      type: '47' as const,
      payment: { type: 'cash' as const },
      lines: [
        {
          name: 'Licencia de software',
          kind: 'service' as const,
          quantity: '1',
          unitPrice: '10000',
          tax: 'exempt' as const,
          withholding: { isr: '2700' },
        },
      ],
    };
    const anonymous = await user.post('/invoices', abroad);
    expect(anonymous.status).toBe(201);
    expect(issueDocumentResponseSchema.parse(anonymous.body).document.buyerName).toBeUndefined();

    const vendor = await newCustomer({
      name: 'Example Software Inc.',
      foreignId: 'US-123456789',
      email: 'billing@example.com',
      address: '1 Market St, San Francisco',
    });
    const named = await user.post('/invoices', { ...abroad, customerId: vendor });
    expect(named.status).toBe(201);
    const [, kept] = await runWithTenant(organizationId, () =>
      EcfDocument.find().sort({ createdAt: 1 }).lean(),
    );
    expect(kept!.xml).toContain('<IdentificadorExtranjero>US-123456789</IdentificadorExtranjero>');
    // A type 47 admits no contact details of its buyer: the customer's are left out.
    expect(kept!.xml).not.toContain('CorreoComprador');
    expect(kept!.xml).not.toContain('DireccionComprador');
  });

  it('keeps the document signed when DGII cannot be reached, to be sent again', async () => {
    dgii.failNext = new TypeError('fetch failed');

    const res = await issue();

    expect(res.status).toBe(201);
    const { document, dgiiError } = issueDocumentResponseSchema.parse(res.body);
    expect(document).toMatchObject({ status: 'signed', submissions: [] });
    expect(dgiiError).toBe(
      'No se pudo conectar con la DGII. El comprobante quedó firmado: envíelo de nuevo más tarde.',
    );

    const retried = await user.post(`/documents/${document.id}/submit`);
    expect(retried.status).toBe(200);
    expect(documentResponseSchema.parse(retried.body).document.status).toBe('in_process');

    const again = await user.post(`/documents/${document.id}/submit`);
    expect(again.status).toBe(409);
  });

  it('says what DGII answered when it refuses the submission', async () => {
    dgii.refuseNext = { service: 'recepcion', status: 400, body: { mensaje: 'Formato inválido' } };

    const { document, dgiiError } = issueDocumentResponseSchema.parse((await issue()).body);

    expect(document.status).toBe('signed');
    expect(dgiiError).toBe('La DGII no aceptó el envío: Formato inválido');
    dgii.refuseNext = { service: 'recepcion', status: 400, body: { mensaje: 'Formato inválido' } };
    const retried = await user.post(`/documents/${document.id}/submit`);
    expect(retried.status).toBe(502);
    expect(apiErrorBodySchema.parse(retried.body).error.code).toBe('DGII_ERROR');
  });

  it.each([
    [
      'a credit-fiscal invoice to a customer without RNC',
      async () => ({ customerId: await newCustomer({ name: 'Ana Pérez' }) }),
      { status: 400, field: 'customerId' },
    ],
    [
      'a credit-fiscal invoice to a foreign customer',
      async () => ({ customerId: await newCustomer({ name: 'Acme Inc.', foreignId: 'P1234567' }) }),
      { status: 400, field: 'customerId' },
    ],
    [
      'a payment abroad to a customer with RNC',
      () =>
        Promise.resolve({
          type: '47' as const,
          incomeType: undefined,
          payment: { type: 'cash' as const },
          lines: [
            {
              name: 'Licencia',
              kind: 'service' as const,
              quantity: '1',
              unitPrice: '100',
              tax: 'exempt' as const,
              withholding: { isr: '27' },
            },
          ],
        }),
      { status: 400, field: 'customerId' },
    ],
    [
      'a consumer invoice of DOP 250,000 to a customer without RNC',
      async () => ({
        type: '32' as const,
        customerId: await newCustomer({ name: 'Ana Pérez' }),
        lines: [
          {
            name: 'Licencia',
            kind: 'service' as const,
            quantity: '1',
            unitPrice: '250000',
            tax: 'exempt' as const,
          },
        ],
      }),
      { status: 400, field: 'customerId' },
    ],
    [
      'an inactive customer',
      async () => {
        await user.patch(`/customers/${customerId}`, { isActive: false });
        return {};
      },
      { status: 400, field: 'customerId' },
    ],
    [
      'a minor expense naming a customer',
      () =>
        Promise.resolve({
          type: '43' as const,
          incomeType: undefined,
          payment: { type: 'cash' as const },
          lines: [
            {
              name: 'Peaje',
              kind: 'service' as const,
              quantity: '1',
              unitPrice: '100',
              tax: 'exempt' as const,
            },
          ],
        }),
      { status: 400, field: 'customerId' },
    ],
    [
      'an unknown customer',
      () => Promise.resolve({ customerId: '0123456789abcdef01234567' }),
      { status: 400, field: 'customerId' },
    ],
    [
      'a due date before today',
      () => Promise.resolve({ payment: { type: 'credit' as const, dueOn: '2026-10-21' } }),
      { status: 400, field: 'payment.dueOn' },
    ],
    [
      'an invoice when the Organization has no address',
      async () => {
        await Organization.updateOne({ _id: organizationId }, { $unset: { address: 1 } });
        return {};
      },
      { status: 409 },
    ],
  ])('refuses %s, consuming no e-NCF', async (_case, setup, expected) => {
    const res = await issue(await setup());

    expect(res.status).toBe(expected.status);
    const { error } = apiErrorBodySchema.parse(res.body);
    if ('field' in expected) expect(error.fields).toHaveProperty([expected.field]);
    expect(await stored()).toEqual([]);
    for (const type of INVOICE_TYPES) expect(await nextNumber(type)).toBe(1);
  });

  it('says how to fix a missing range', async () => {
    await runWithTenant(organizationId, () => Sequence.deleteMany({ documentType: '31' }));

    const res = await issue();

    expect(res.status).toBe(409);
    expect(apiErrorBodySchema.parse(res.body).error.message).toBe(
      'No hay secuencias disponibles para el tipo 31. Registre en Secuencias un rango autorizado por la DGII.',
    );
  });

  it('never changes a document already issued when its customer changes', async () => {
    const { document } = issueDocumentResponseSchema.parse((await issue()).body);
    const [before] = await stored();

    await user.put(`/customers/${customerId}`, {
      name: 'Hotel Renombrado, S.R.L.',
      rnc: '101000009',
      email: 'nuevo@hotel.example',
    });
    await user.patch(`/customers/${customerId}`, { isActive: false });

    const after = documentResponseSchema.parse((await user.get(`/documents/${document.id}`)).body);
    expect(after.document).toMatchObject({ buyerName: HOTEL.name, buyerRnc: HOTEL.rnc });
    const [kept] = await stored();
    expect(kept!.xml).toBe(before!.xml);
    expect(kept!.xml).toContain(`<RazonSocialComprador>${HOTEL.name}</RazonSocialComprador>`);
  });
});

describe('GET /api/documents/:id', () => {
  it('answers a document’s detail, its XML as issued and its printed representation', async () => {
    const { document } = issueDocumentResponseSchema.parse((await issue()).body);
    const [kept] = await stored();

    const detail = documentResponseSchema.parse((await user.get(`/documents/${document.id}`)).body);
    expect(detail.document).toEqual(document);
    expect(detail.document.securityCode).toBe(kept!.securityCode);

    const xml = await user.get(`/documents/${document.id}/xml`);
    expect(xml.headers['content-type']).toMatch(/^application\/xml/);
    expect(xml.headers['content-disposition']).toBe(`attachment; filename="${document.fileName}"`);
    expect(xml.headers['cache-control']).toBe('private, no-store');
    expect(xml.text).toBe(kept!.xml);

    const pdf = await user.get(`/documents/${document.id}/pdf`).buffer(true);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toBe(`inline; filename="${RNC}E310000000001.pdf"`);
    const [page] = await pdfPages(pdf.body as Buffer);
    for (const shown of [
      'Factura de Crédito Fiscal Electrónica',
      'e-NCF: E310000000001',
      'Hotel Ejemplo, S.A.',
      'Total 2,950.00',
      `Código de seguridad: ${kept!.securityCode}`,
    ]) {
      expect(page).toContain(shown);
    }
  });
});

describe('permissions', () => {
  it('lets a viewer read documents but not issue or send them', async () => {
    const { document } = issueDocumentResponseSchema.parse((await issue()).body);
    const viewer = await dashboardUser(app, organizationId, ['billing.invoices.view']);

    expect((await viewer.get('/documents')).status).toBe(200);
    expect((await viewer.get(`/documents/${document.id}/pdf`)).status).toBe(200);
    expect((await issue({}, viewer)).status).toBe(403);
    expect((await viewer.post(`/documents/${document.id}/submit`)).status).toBe(403);
  });

  it('closes the documents to a role without billing.invoices.view', async () => {
    const customers = await dashboardUser(app, organizationId, ['billing.customers.manage']);

    expect((await customers.get('/documents')).status).toBe(403);
    expect((await customers.get('/documents/export')).status).toBe(403);
  });
});

describe('another Organization’s documents', () => {
  it('are never listed, shown, downloaded or sent: 404, as if unknown', async () => {
    const { document } = issueDocumentResponseSchema.parse((await issue()).body);
    const other = (await billingOrganization(context, '131000002')).admin;

    for (const path of ['', '/xml', '/pdf']) {
      expect((await other.get(`/documents/${document.id}${path}`)).status, path).toBe(404);
    }
    expect((await other.post(`/documents/${document.id}/submit`)).status).toBe(404);
  });

  it('cannot be issued to another Organization’s customer', async () => {
    const other = (await billingOrganization(context, '131000002')).admin;

    const res = await issue({}, other);

    expect(res.status).toBe(400);
    expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty('customerId');
  });
});

describe('the legal tip, prices with ITBIS, discounts and surcharges', () => {
  const food = (changes: Partial<IssueInvoiceRequest['lines'][number]> = {}) => ({
    name: 'Parrillada',
    kind: 'good' as const,
    quantity: '2',
    unitPrice: '500',
    tax: 'itbis18' as const,
    ...changes,
  });
  const takeout = food({ name: 'Para llevar', quantity: '1', unitPrice: '100', legalTip: false });
  const restaurant = (changes: Partial<IssueInvoiceRequest> = {}): IssueInvoiceRequest =>
    subscription({
      payment: { type: 'cash' },
      legalTip: true,
      lines: [food(), takeout],
      ...changes,
    });

  const issuedFrom = async (request: IssueInvoiceRequest) => {
    const res = await user.post('/invoices', request);
    expect(res.status).toBe(201);
    return issueDocumentResponseSchema.parse(res.body).document;
  };

  it('charges the legal tip on the lines that carry it, apart from the ITBIS, and states it', async () => {
    const document = await issuedFrom(restaurant());

    // 10% of the 1,000.00 consumed there; ITBIS on all 1,100.00; the tip is not taxed.
    expect(document.total).toBe('1398.00');
    expect(document.totals).toEqual({
      taxed: '1100.00',
      itbis: '198.00',
      legalTip: '100.00',
      total: '1398.00',
    });
    expect(document.lines.map((line) => line.legalTip)).toEqual([true, undefined]);
    const [kept] = await stored();
    expect(await dgiiXsdErrors('31', kept!.xml, { signed: true })).toEqual([]);
    expect(kept!.xml).toContain('<TipoImpuesto>001</TipoImpuesto>');
  });

  it('charges no tip unless asked: omitted means off', async () => {
    const document = await issuedFrom(restaurant({ legalTip: undefined, lines: [food()] }));

    expect(document.totals.legalTip).toBeUndefined();
    expect(document.lines[0]!.legalTip).toBeUndefined();
    expect(document.total).toBe('1180.00');
  });

  it('issues prices that include ITBIS with a discount, and reads both back', async () => {
    const document = await issuedFrom(
      subscription({
        payment: { type: 'cash' },
        pricesIncludeTax: true,
        lines: [food({ quantity: '1', unitPrice: '590' })],
        adjustments: [
          {
            kind: 'discount',
            description: 'Cortesía',
            tax: 'itbis18',
            mode: 'percent',
            value: '10',
          },
        ],
      }),
    );

    // 590 with ITBIS is 500; less 10% is 450; ITBIS 81.
    expect(document.totals).toEqual({ taxed: '450.00', itbis: '81.00', total: '531.00' });
    expect(document.pricesIncludeTax).toBe(true);
    expect(document.adjustments).toEqual([
      {
        kind: 'discount',
        description: 'Cortesía',
        tax: 'itbis18',
        mode: 'percent',
        value: '10.00',
        amount: '50.00',
      },
    ]);
    const [kept] = await stored();
    expect(await dgiiXsdErrors('31', kept!.xml, { signed: true })).toEqual([]);
  });

  it('refuses a tip on a type that does not admit it, naming the field, and issues nothing', async () => {
    const res = await user.post('/invoices', {
      type: '43',
      payment: { type: 'cash' },
      legalTip: true,
      lines: [food({ tax: 'exempt' })],
    });

    expect(res.status).toBe(400);
    expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty(['legalTip']);
    expect(await stored()).toEqual([]);
  });

  describe('POST /api/invoices/preview', () => {
    it('answers what issuing would state, and issues nothing', async () => {
      const res = await user.post('/invoices/preview', restaurant());

      expect(res.status).toBe(200);
      const { preview } = documentPreviewResponseSchema.parse(res.body);
      expect(preview).toEqual({
        lines: [{ amount: '1000.00' }, { amount: '100.00' }],
        adjustments: [],
        totals: { taxed: '1100.00', itbis: '198.00', legalTip: '100.00', total: '1398.00' },
      });
      expect(await stored()).toEqual([]);
      expect(dgii.callsTo('recepcion')).toEqual([]);
      expect(await nextNumber('31')).toBe(1);
    });

    it('states exactly what issuing then states, ITBIS-inclusive centavo included', async () => {
      // DGII derives the base and the ITBIS itself: 100 with ITBIS comes to 100.01 (84.75 + 15.26).
      const request = subscription({
        payment: { type: 'cash' },
        pricesIncludeTax: true,
        lines: [food({ quantity: '1', unitPrice: '100' })],
      });

      const { preview } = documentPreviewResponseSchema.parse(
        (await user.post('/invoices/preview', request)).body,
      );
      const document = await issuedFrom(request);

      expect(preview.totals.total).toBe('100.01');
      expect(preview.totals).toEqual(document.totals);
    });

    it('applies the rules issuing applies: the same refusal, with its field', async () => {
      const res = await user.post(
        '/invoices/preview',
        restaurant({
          adjustments: [
            {
              kind: 'discount',
              description: 'Cortesía',
              tax: 'exempt',
              mode: 'percent',
              value: '10',
            },
          ],
        }),
      );

      expect(res.status).toBe(400);
      expect(apiErrorBodySchema.parse(res.body).error.fields).toHaveProperty(['adjustments.0.tax']);
    });

    it('is for those who issue: a viewer cannot', async () => {
      const viewer = await dashboardUser(app, organizationId, ['billing.invoices.view']);

      expect((await viewer.post('/invoices/preview', restaurant())).status).toBe(403);
    });
  });
});
