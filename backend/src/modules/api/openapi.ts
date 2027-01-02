import {
  idempotencyKeySchema,
  WEBHOOK_EVENT_ID_HEADER,
  WEBHOOK_EVENT_TYPE_HEADER,
  WEBHOOK_EVENTS,
  WEBHOOK_SIGNATURE_HEADER,
  apiErrorBodySchema,
  webhookEventSchema,
  IDEMPOTENCY_KEY_HEADER,
  ORGANIZATION_HEADER,
} from '@billingsoft/shared';
import { z } from 'zod';
import { OPERATIONS, type Operation } from './operations';
import { GUIDES } from './guide';

/**
 * The OpenAPI 3.1 document of the public API (implementation plan 11.3), generated from the schemas
 * that validate requests and responses (`@billingsoft/shared`) and the operations table, so it
 * cannot drift from the behavior. Served at `/v1/openapi.json` and rendered at `/v1/docs`.
 */

type Json = Record<string, unknown>;

/** A zod schema as a JSON Schema (2020-12, which OpenAPI 3.1 uses). */
function jsonSchema(schema: z.ZodType, io: 'input' | 'output'): Json {
  const converted = z.toJSONSchema(schema, {
    io,
    unrepresentable: 'any',
    reused: 'inline',
  }) as Json;
  delete converted.$schema;
  return converted;
}

const errorResponse = (description: string): Json => ({
  description,
  content: { 'application/json': { schema: jsonSchema(apiErrorBodySchema, 'output') } },
});

function operationObject(operation: Operation): Json {
  const parameters: Json[] = [
    ...[...operation.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
      name,
      in: 'path',
      required: true,
      schema: { type: 'string' },
    })),
    ...(operation.query ?? []).map((query) => ({
      name: query.name,
      in: 'query',
      required: query.required,
      description: query.description,
      schema: { type: 'string' },
    })),
    ...(operation.partnerOnly
      ? []
      : [
          {
            name: ORGANIZATION_HEADER,
            in: 'header',
            required: false,
            description:
              'For a partner’s key: the id of the customer Organization to act for, as `POST /partner/organizations` returned it. Without it the key acts for its own Organization.',
            schema: { type: 'string' },
          },
        ]),
    ...(operation.idempotent
      ? [
          {
            name: IDEMPOTENCY_KEY_HEADER,
            in: 'header',
            required: true,
            description:
              'A unique value per document you mean to create (a UUID). Repeating it with the same request returns the original response instead of issuing again; with a different request it is refused (409).',
            schema: jsonSchema(idempotencyKeySchema, 'input'),
          },
        ]
      : []),
  ];
  const { success } = operation;
  return {
    tags: [operation.tag],
    summary: operation.summary,
    ...(operation.description && { description: operation.description }),
    parameters,
    ...(operation.body && {
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: jsonSchema(operation.body, 'input'),
            ...(operation.example !== undefined && { example: operation.example }),
          },
        },
      },
    }),
    responses: {
      [String(success.status)]: {
        description: success.description,
        ...(success.status !== 204 && {
          content: {
            [success.contentType ?? 'application/json']: success.schema
              ? { schema: jsonSchema(success.schema, 'output') }
              : { schema: { type: 'string', format: 'binary' } },
          },
        }),
      },
      '400': errorResponse('The request does not meet the rules; `error.fields` names each field.'),
      '401': errorResponse('Missing, unknown or revoked API key.'),
      '403': errorResponse(
        'The Organization is not active or its plan does not include the API, or (partner routes) it is not a partner.',
      ),
      '404': errorResponse(
        'Not found (also for another Organization’s resource, or a customer that is not yours).',
      ),
      '409': errorResponse(
        'Conflict: no e-NCF range, no certificate, a certification step whose requirement is missing, or an Idempotency-Key clash. `TOTAL_MISMATCH` (issuing and previewing documents): the `expectedTotal` sent is not the total BillingSoft states; nothing was issued, and `error.details` carries its `totals` (and `otherCurrency`).',
      ),
      '429': errorResponse('Too many requests for this key and Organization (300 per minute).'),
    },
  };
}

/** What the `data` of the events that carry any looks like (documents' are built from their type). */
const EVENT_DATA_EXAMPLES: Partial<Record<(typeof WEBHOOK_EVENTS)[number], Json>> = {
  'certificate.uploaded': { holder: 'María Pérez', validTo: '2027-10-22T00:00:00.000Z' },
  'certificate.expiring': {
    validTo: '2026-11-21T00:00:00.000Z',
    daysLeft: 30,
    expired: false,
  },
  'sequence.expiring': {
    documentType: '31',
    expiresOn: '2027-12-31',
    daysLeft: 30,
    expired: false,
  },
  'certification.progressed': {
    stage: 'data_tests',
    phase: 'running',
    activity: 'sending_test_set',
  },
  'certification.needs_action': {
    stage: 'application',
    phase: 'blocked',
    activity: 'application_rejected',
    message: 'El representante no figura en la Oficina Virtual.',
    hint: 'representative',
  },
};

export function buildOpenApi(): Json {
  const paths: Record<string, Record<string, Json>> = {};
  for (const operation of OPERATIONS.filter((o) => !o.internal)) {
    (paths[operation.path] ??= {})[operation.method] = operationObject(operation);
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'BillingSoft API',
      version: '1.0.0',
      description:
        'Issue and follow Dominican e-CF documents on behalf of one Organization. The API is part of the Pro and Max plans, the Partner plan and custom plans, not Esencial (a key of any other Organization answers 403). Authenticate with `Authorization: Bearer <API key>` (create keys in the dashboard, under Integraciones). Amounts are decimal strings, never numbers. Additive changes keep `/v1`; breaking ones go to `/v2`. A key acts for its whole Organization. A partner (such as a software vendor issuing for its customers) provisions their Organizations with `/partner/organizations` and then acts for each one with the same key, naming it in the `BillingSoft-Organization` header; each customer completes DGII’s certification and manages its digital certificate in the BillingSoft dashboard. The guides below (also `x-guides` in the OpenAPI document) explain how to integrate a point of sale, how BillingSoft computes amounts (with a file of cases to check your own arithmetic against), refunds with credit notes, how to retry safely, how to behave when DGII is down, and how to serve many businesses.',
    },
    'x-guides': GUIDES,
    servers: [{ url: 'https://api.billingsoft.net/v1' }],
    security: [{ bearer: [] }],
    tags: [
      { name: 'Documents' },
      { name: 'Sequences' },
      { name: 'Received' },
      { name: 'Webhook' },
      { name: 'Account' },
      { name: 'Certification' },
      { name: 'Partner' },
    ],
    paths,
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
    },
    webhooks: Object.fromEntries(
      WEBHOOK_EVENTS.map((event) => [
        event,
        {
          post: {
            summary: `The ${event} event`,
            description: `Sent to your webhook URL. Headers: \`${WEBHOOK_SIGNATURE_HEADER}: t=<unix seconds>,v1=<hex>\` where v1 is HMAC-SHA256, with your webhook secret, of \`<t>.<raw body>\` (reject old \`t\`); \`${WEBHOOK_EVENT_ID_HEADER}\` and \`${WEBHOOK_EVENT_TYPE_HEADER}\`. Answer 2xx to acknowledge. Failures are retried with growing delays for about 8 hours, with the same event id: deduplicate on it.`,
            requestBody: {
              content: {
                'application/json': {
                  schema: jsonSchema(webhookEventSchema, 'output'),
                  example: {
                    id: '6f1c…',
                    type: event,
                    createdAt: '2026-10-22T14:06:00.000Z',
                    data: event.startsWith('document.')
                      ? { documentId: '…', encf: 'E310000000001', status: event.slice(9) }
                      : (EVENT_DATA_EXAMPLES[event] ?? {}),
                  },
                },
              },
            },
            responses: { '200': { description: 'Received.' } },
          },
        },
      ]),
    ),
  };
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** A plain, script-free page of the API's documentation, from the same OpenAPI document. */
export function renderDocsPage(spec: Json = buildOpenApi()): string {
  const paths = spec.paths as Record<string, Record<string, Json>>;
  const sections = Object.entries(paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => {
      const body = (operation.requestBody as Json | undefined)?.content as Json | undefined;
      const json = body?.['application/json'] as Json | undefined;
      return `<section id="${method}-${escapeHtml(path)}">
<h2><code>${method.toUpperCase()} /v1${escapeHtml(path)}</code></h2>
<p><strong>${escapeHtml(String(operation.summary))}</strong></p>
${typeof operation.description === 'string' ? `<p>${escapeHtml(operation.description)}</p>` : ''}
${json?.example ? `<h3>Example request</h3><pre>${escapeHtml(JSON.stringify(json.example, null, 2))}</pre>` : ''}
${json?.schema ? `<details><summary>Request schema</summary><pre>${escapeHtml(JSON.stringify(json.schema, null, 2))}</pre></details>` : ''}
</section>`;
    }),
  );
  const info = spec.info as Json;
  const guides = GUIDES.map(
    (guide) =>
      `<section><h2>${escapeHtml(guide.title)}</h2>${guide.paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('')}</section>`,
  );
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BillingSoft API</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:60rem;margin:0 auto;padding:1rem}pre{overflow:auto;background:#f4f6f8;padding:.75rem;border-radius:6px}section{border-top:1px solid #d5dbe1;margin-top:1.5rem}</style></head><body><h1>${escapeHtml(String(info.title))}</h1><p>${escapeHtml(String(info.description))}</p><p>Machine-readable: <a href="/v1/openapi.json">openapi.json</a>. Webhook events: ${WEBHOOK_EVENTS.map((e) => `<code>${e}</code>`).join(', ')}.</p>${guides.join('\n')}${sections.join('\n')}</body></html>`;
}
