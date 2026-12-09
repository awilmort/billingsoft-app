import { IDEMPOTENCY_KEY_HEADER } from '@billingsoft/shared';

/**
 * The public API call the marketing site shows: issuing a tax-credit invoice. api-sample.test.ts
 * checks both bodies against the API's own schemas, so the example never drifts from the contract.
 */
export const SAMPLE_INVOICE_REQUEST = {
  type: '31',
  buyer: { name: 'Hotel Ejemplo, S.A.', rnc: '101000002' },
  incomeType: '01',
  payment: { type: 'cash' },
  lines: [
    {
      name: 'Suscripción mensual',
      kind: 'service',
      quantity: '1',
      unitPrice: '2500.00',
      tax: 'itbis18',
    },
  ],
};

export const SAMPLE_INVOICE_RESPONSE = {
  documentId: '6721f0c4e8b1a2d3f4a5b6c7',
  encf: 'E310000000124',
  type: '31',
  status: 'in_process',
  trackId: '3f1d2c4b-8a9e-4f6d-b7c5-1e2a3b4c5d6e',
  total: '2950.00',
  lines: [{ amount: '2500.00' }],
  adjustments: [],
  totals: { taxed: '2500.00', itbis: '450.00', total: '2950.00' },
  securityCode: 'Xk3d9A',
  qrUrl:
    'https://ecf.dgii.gov.do/ecf/ConsultaTimbre?RncEmisor=131000001&ENCF=E310000000124&FechaEmision=22-10-2026&MontoTotal=2950.00&FechaFirma=22-10-2026%2010:05:09&CodigoSeguridad=Xk3d9A',
};

/** The request as it goes over the wire: method and path, headers, then the JSON body. */
export const SAMPLE_INVOICE_HTTP = [
  'POST https://api.billingsoft.net/v1/invoices',
  'Authorization: Bearer bs_live_…',
  `${IDEMPOTENCY_KEY_HEADER}: 8c2f6a1e-4b7d-4e19-9f3a-5d0c2b7e1a64`,
  'Content-Type: application/json',
  '',
  JSON.stringify(SAMPLE_INVOICE_REQUEST, null, 2),
].join('\n');
