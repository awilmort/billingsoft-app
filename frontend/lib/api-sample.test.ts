import { apiDocumentRequestSchema, apiDocumentResponseSchema } from '@billingsoft/shared';
import { describe, expect, it } from 'vitest';
import { API_DOCS_URL } from './api-docs';
import { SAMPLE_INVOICE_HTTP, SAMPLE_INVOICE_REQUEST, SAMPLE_INVOICE_RESPONSE } from './api-sample';

describe('the marketing API sample', () => {
  it('is a request the API accepts', () => {
    expect(apiDocumentRequestSchema('invoices').safeParse(SAMPLE_INVOICE_REQUEST).error).toBe(
      undefined,
    );
  });

  it('shows a response the API could answer', () => {
    expect(apiDocumentResponseSchema.safeParse(SAMPLE_INVOICE_RESPONSE).error).toBe(undefined);
  });

  it('calls the API host the documentation lives on, with the request body', () => {
    expect(SAMPLE_INVOICE_HTTP).toContain(`POST ${new URL(API_DOCS_URL).origin}/v1/invoices`);
    expect(SAMPLE_INVOICE_HTTP).toContain('Idempotency-Key: ');
    expect(SAMPLE_INVOICE_HTTP).toContain('"rnc": "101000002"');
  });
});
