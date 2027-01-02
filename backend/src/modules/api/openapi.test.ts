import {
  WEBHOOK_EVENTS,
  apiDocumentRequestSchema,
  annulSequencesRequestSchema,
} from '@billingsoft/shared';
import type { Express, RequestHandler, Router } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { billingTestApp } from '../../../test/billing';
import { useTestDatabase } from '../../../test/database';
import { OPERATIONS, EXAMPLES } from './operations';
import { buildOpenApi } from './openapi';
import { v1Router } from './v1.routes';

useTestDatabase();

/** `METHOD /path` of every route a router registers, with `:id` written `{id}`. */
function routesOf(router: Router): string[] {
  return (
    (router.stack as { route?: { path: string; methods: Record<string, boolean> } }[])
      .flatMap((layer) =>
        layer.route
          ? Object.keys(layer.route.methods).map(
              (method) => `${method} ${layer.route!.path.replace(/:(\w+)/g, '{$1}')}`,
            )
          : [],
      )
      // The documentation itself, and the public conformance cases, are not operations.
      .filter((route) => !/\/(openapi\.json|docs|conformance\/totals\.json)$/.test(route))
  );
}

describe('the published API documentation', () => {
  it('covers every v1 route, and documents nothing that is not one', () => {
    // The router only mounts handlers while it is built: these are never called.
    const handler: RequestHandler = () => undefined;
    const router = v1Router({
      certificates: { active: handler, upload: [handler] },
      embed: { createSession: [handler] },
      income: { list: [handler] },
    } as unknown as Parameters<typeof v1Router>[0]);

    expect(routesOf(router).sort()).toEqual(
      OPERATIONS.map((operation) => `${operation.method} ${operation.path}`).sort(),
    );
  });

  it('has request examples the API accepts, so examples cannot drift', () => {
    for (const operation of OPERATIONS.filter((o) => o.example !== undefined)) {
      const result = operation.body!.safeParse(operation.example);
      expect(result.error?.issues, operation.path).toBeUndefined();
    }
    expect(apiDocumentRequestSchema('other').safeParse(EXAMPLES.other).success).toBe(true);
    expect(annulSequencesRequestSchema.safeParse(EXAMPLES.annul).success).toBe(true);
  });

  it('describes every document type’s fields from the validating schema, and every webhook event', () => {
    const spec = buildOpenApi() as {
      paths: Record<
        string,
        Record<
          string,
          {
            requestBody?: {
              content: Record<string, { schema: { properties: Record<string, unknown> } }>;
            };
          }
        >
      >;
      webhooks: Record<string, unknown>;
    };

    const invoice = spec.paths['/invoices']!.post!.requestBody!.content['application/json']!.schema;
    expect(Object.keys(invoice.properties)).toEqual(
      expect.arrayContaining(['type', 'buyer', 'incomeType', 'payment', 'lines', 'reference']),
    );
    expect(Object.keys(spec.webhooks)).toEqual([...WEBHOOK_EVENTS]);
  });

  it('is served publicly, as JSON and as a page', async () => {
    const { app } = billingTestApp();
    const typedApp: Express = app;

    const json = await request(typedApp).get('/v1/openapi.json');
    const page = await request(typedApp).get('/v1/docs');

    expect(json.body).toMatchObject({ openapi: '3.1.0', info: { title: 'BillingSoft API' } });
    expect(page.text).toContain('POST /v1/invoices');
    expect(page.text).not.toContain('<script');
  });

  it('carries the integration guides, in the document and on the page, and they name real routes', async () => {
    const { app } = billingTestApp();
    const spec = buildOpenApi() as { 'x-guides': { title: string; paragraphs: string[] }[] };

    const page = await request(app).get('/v1/docs');

    expect(spec['x-guides'].map((guide) => guide.title)).toContain('Integrating a point of sale');
    expect(page.text).toContain('Integrating a point of sale');
    expect(page.text).toContain('When DGII is down');
    // Every `METHOD /path` a guide mentions is an operation of the API.
    const known = new Set(OPERATIONS.map((operation) => `${operation.method} ${operation.path}`));
    const text = spec['x-guides'].flatMap((guide) => guide.paragraphs).join(' ');
    for (const [, method, path] of text.matchAll(/`(GET|POST|PUT) (\/[a-z{}/-]+)/g)) {
      expect(known.has(`${method!.toLowerCase()} ${path}`), `${method} ${path}`).toBe(true);
    }
  });
});
