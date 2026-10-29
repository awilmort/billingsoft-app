import { Types } from 'mongoose';
import type { Readable } from 'node:stream';
import type { Response } from 'superagent';
import { beforeEach, describe, expect, it } from 'vitest';
import { billingOrganization, billingTestApp } from '../../../test/billing';
import { dashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import type { DocumentStatusChange } from './documentEvents';

useTestDatabase();

let context: ReturnType<typeof billingTestApp>;
let organizationId: Types.ObjectId;
let admin: Awaited<ReturnType<typeof billingOrganization>>['admin'];

beforeEach(async () => {
  context = billingTestApp();
  ({ organizationId, admin } = await billingOrganization(context, '131000001'));
});

const change = (changed: Types.ObjectId, documentId = 'doc-1'): DocumentStatusChange => ({
  organizationId: String(changed),
  documentId,
  status: 'accepted',
});

/**
 * Opens the status stream, publishes `changes` once it is open, and returns what the stream sent
 * up to the first event of `last`.
 */
function streamWhile(changes: DocumentStatusChange[], last: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let published = false;
    const request = admin
      .get('/documents/events')
      .buffer(false)
      .parse((response: Response) => {
        // Superagent types the parsed response, not the stream it parses.
        const res = response as unknown as Readable;
        let text = '';
        // Closing the stream ourselves ends it with a reset: expected, not a failure.
        res.on('error', () => undefined);
        res.on('data', (chunk: Buffer) => {
          text += chunk.toString();
          if (!published) {
            published = true;
            for (const each of changes) context.documentEvents.publish(each);
          }
          if (text.includes(last)) {
            resolve(text);
            res.destroy();
          }
        });
      });
    request.end((err: unknown) => {
      if (err instanceof Error) reject(err);
    });
  });
}

describe('GET /api/documents/events', () => {
  it('streams the status changes of the Organization’s documents, and no other’s', async () => {
    const text = await streamWhile(
      [
        change(organizationId, 'mine'),
        change(new Types.ObjectId(), 'theirs'),
        change(organizationId, 'last'),
      ],
      'last',
    );

    expect(text).toContain(': connected');
    expect(text).toContain('data: {"documentId":"mine","status":"accepted"}');
    expect(text).not.toContain('theirs');
  });

  it('refuses a user who may not see documents', async () => {
    const stranger = await dashboardUser(context.app, organizationId, []);

    const res = await stranger.get('/documents/events');

    expect(res.status).toBe(403);
  });
});
