import { createApp } from './app';
import { loadEnv } from './config/env';
import { connectMongo, disconnectMongo, pingMongo } from './db/mongo';
import { createEmailSender } from './lib/email';
import { createLogger } from './lib/logger';
import { startBackgroundJobs } from './jobs/backgroundJobs';
import { billingAutorun } from './modules/billing/autorun';
import { createHandyPayClient, keyMode } from './modules/collections/handypay.client';
import { createDocumentEvents } from './modules/documents/documentEvents';
import { createAwsKmsDataKeys } from './modules/certificates/dataKeys';
import { createMonitoring } from './modules/monitoring/monitoring.service';
import { createRequestMetrics } from './modules/monitoring/requestMetrics';

const env = loadEnv();
const logger = createLogger(env.LOG_LEVEL);
if (env.NODE_ENV === 'production' && !env.TURNSTILE_SECRET_KEY) {
  logger.warn('TURNSTILE_SECRET_KEY is not set: sign-up and the contact form have no bot check');
}

await connectMongo(env.MONGODB_URI, logger);

const dataKeys = createAwsKmsDataKeys(env.AWS_REGION, env.KMS_KEY_ID);
const now = () => new Date();
// One bus for both: the polling job learns DGII's verdicts, the API tells the dashboards.
const documentEvents = createDocumentEvents();

const emailSender = createEmailSender(env, logger);
const metrics = createRequestMetrics(now);
const monitoring = createMonitoring({
  origins: env,
  metrics,
  emailSender,
  alertRecipient: env.OPERATIONS_ALERT_EMAIL ?? env.CONTACT_NOTIFICATION_EMAIL,
  logger,
  now,
});
// Card collection through HandyPay: off unless switched on (Env.HANDYPAY_ENABLED).
const handyPay =
  env.HANDYPAY_ENABLED === 'true'
    ? createHandyPayClient({ apiKey: env.HANDYPAY_API_KEY! })
    : undefined;
const app = createApp(env, logger, {
  collectionProvider: handyPay,
  monitoring,
  metrics,
  pingMongo,
  emailSender,
  dataKeys,
  documentEvents,
  now,
});
const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, dgiiEnvironment: env.DGII_ENVIRONMENT }, 'API listening');
});

const stopBackgroundJobs = startBackgroundJobs(env, logger, {
  monitoring: env.NODE_ENV === 'production' ? monitoring : undefined,
  billing: billingAutorun(env) ? { appOrigin: env.APP_ORIGIN } : undefined,
  handypay: handyPay && {
    provider: handyPay,
    apiKeyMode: keyMode(env.HANDYPAY_API_KEY!),
    appOrigin: env.APP_ORIGIN,
  },
  emailSender,
  dataKeys,
  documentEvents,
  now,
});

// Render sends SIGTERM on every deploy: finish in-flight requests and job runs, then close the
// database. The dashboards' status streams never finish by themselves: after the grace period they
// are cut, and the browsers reconnect to the new instance.
const SHUTDOWN_GRACE_MS = 10_000;
function shutdown(signal: NodeJS.Signals) {
  logger.info({ signal }, 'Shutting down');
  setTimeout(() => server.closeAllConnections(), SHUTDOWN_GRACE_MS).unref();
  server.close(() => {
    void stopBackgroundJobs()
      .then(disconnectMongo)
      .finally(() => process.exit(0));
  });
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
