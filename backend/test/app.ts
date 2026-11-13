import { pino } from 'pino';
import { createApp, type AppConfig, type AppDependencies } from '../src/app';
import type { EmailMessage, EmailSender } from '../src/lib/email';
import { EDGE_SECRET_HEADER } from '../src/middleware/edge';
import { REQUESTED_WITH_HEADER, REQUESTED_WITH_VALUE } from '../src/middleware/csrf';
import { createDocumentEvents } from '../src/modules/documents/documentEvents';
import { createMonitoring } from '../src/modules/monitoring/monitoring.service';
import { createRequestMetrics } from '../src/modules/monitoring/requestMetrics';
import { LocalDataKeys } from './dataKeys';

export const TEST_APP_ORIGIN = 'http://app.localhost:3000';
export const TEST_ADMIN_ORIGIN = 'http://admin.localhost:3000';
export const TEST_MARKETING_ORIGIN = 'http://localhost:3000';
export const TEST_EDGE_SECRET = 'test-edge-secret-that-is-long-enough-0123456789';
export const TEST_TOTP_KEY = Buffer.alloc(32, 42).toString('base64');
export const TEST_CONTACT_INBOX = 'ventas@billingsoft.test';
export const TEST_OPERATIONS_INBOX = 'operaciones@billingsoft.test';

export const testConfig: AppConfig = {
  TRUST_PROXY: 0,
  DGII_ENVIRONMENT: 'testecf',
  APP_ORIGIN: TEST_APP_ORIGIN,
  ADMIN_ORIGIN: TEST_ADMIN_ORIGIN,
  MARKETING_ORIGIN: TEST_MARKETING_ORIGIN,
  EDGE_SECRET: TEST_EDGE_SECRET,
  TOTP_ENCRYPTION_KEY: TEST_TOTP_KEY,
  CONTACT_NOTIFICATION_EMAIL: TEST_CONTACT_INBOX,
};

/** Captures every email the app sends, instead of sending it. */
export class TestOutbox implements EmailSender {
  readonly messages: EmailMessage[] = [];

  send(message: EmailMessage): Promise<void> {
    this.messages.push(message);
    return Promise.resolve();
  }

  /** The token in the link of the latest email sent to `to`. */
  latestTokenFor(to: string): string {
    const message = this.messages.findLast((m) => m.to === to);
    const token = message && /[?&]token=([^\s&]+)/.exec(message.text)?.[1];
    if (!token) throw new Error(`No email with a token was sent to ${to}`);
    return decodeURIComponent(token);
  }
}

/** A clock tests move forward explicitly. */
export class TestClock {
  constructor(private current = new Date('2026-10-06T12:00:00Z')) {}

  now = (): Date => new Date(this.current);

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export function buildTestApp(
  overrides: Partial<AppDependencies> = {},
  config: Partial<AppConfig> = {},
) {
  const outbox = new TestOutbox();
  const clock = new TestClock();
  const logger = pino({ level: 'silent' });
  const metrics = createRequestMetrics(clock.now);
  const monitoring = createMonitoring({
    origins: testConfig,
    metrics,
    emailSender: outbox,
    alertRecipient: TEST_OPERATIONS_INBOX,
    logger,
    now: clock.now,
  });
  const dataKeys = new LocalDataKeys();
  const documentEvents = createDocumentEvents();
  const app = createApp({ ...testConfig, ...config }, logger, {
    monitoring,
    metrics,
    pingMongo: () => Promise.resolve(true),
    emailSender: outbox,
    dataKeys,
    documentEvents,
    now: clock.now,
    ...overrides,
  });
  return { app, outbox, clock, dataKeys, metrics, monitoring, documentEvents };
}

/** The headers the frontend's forwarding and API client add to a browser request on `origin`. */
const headersFrom = (origin: string) => ({
  [EDGE_SECRET_HEADER]: TEST_EDGE_SECRET,
  Origin: origin,
  [REQUESTED_WITH_HEADER]: REQUESTED_WITH_VALUE,
});

/** A request from the dashboard (app.billingsoft.net). */
export const browserHeaders = headersFrom(TEST_APP_ORIGIN);
/** A request from the admin console (admin.billingsoft.net). */
export const adminHeaders = headersFrom(TEST_ADMIN_ORIGIN);
/** A request from the marketing site (billingsoft.net). */
export const marketingHeaders = headersFrom(TEST_MARKETING_ORIGIN);
