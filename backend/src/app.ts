import cookieParser from 'cookie-parser';
import express, { Router } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Env } from './config/env';
import type { EmailSender } from './lib/email';
import type { Logger } from './lib/logger';
import { createTurnstile, type Turnstile } from './lib/turnstile';
import { createSecretBox } from './lib/secretBox';
import { csrfGuard } from './middleware/csrf';
import { requireEdgeSecret } from './middleware/edge';
import { errorHandler } from './middleware/errorHandler';
import { notFound } from './middleware/notFound';
import { globalRateLimit } from './middleware/rateLimit';
import { loadSession, requireAuth, requireOperator } from './middleware/session';
import type { SessionSurface } from './modules/sessions/session.model';
import { authRouter } from './modules/auth/auth.routes';
import { createAuthService } from './modules/auth/auth.service';
import { createTwoFactorService } from './modules/auth/twoFactor';
import { twoFactorRouter } from './modules/auth/twoFactor.routes';
import { createCertificateCustody } from './modules/certificates/certificateCustody';
import {
  certificateHandlers,
  certificatesRouter,
} from './modules/certificates/certificates.routes';
import { dashboardRouter } from './modules/dashboard/dashboard.routes';
import type { DataKeyProvider } from './modules/certificates/dataKeys';
import { contactRouter } from './modules/contact/contact.routes';
import { signupRouter } from './modules/signup/signup.routes';
import { createSignup } from './modules/signup/signup.service';
import { createInvitations } from './modules/invitations/invitations.service';
import { subscriptionRouter } from './modules/subscriptions/subscriptions.routes';
import { createPriceChanges } from './modules/billing/priceChanges.service';
import { createEntitlements } from './modules/subscriptions/entitlements.service';
import { createCancellationRequests } from './modules/subscriptions/cancellationRequest';
import { createCustomPlanRequests } from './modules/subscriptions/customPlanRequest';
import { createSubscriptions } from './modules/subscriptions/subscriptions.service';
import { customersRouter } from './modules/customers/customers.routes';
import { createDgiiClients } from './modules/dgii/clients';
import { createDirectory } from './modules/directory/directory.service';
import type { DocumentEvents } from './modules/documents/documentEvents';
import { documentsRouter, invoicesRouter } from './modules/documents/documents.routes';
import { createApiKeys } from './modules/apiClients/apiKeys.service';
import { apiKeysRouter } from './modules/apiClients/apiKeys.routes';
import { createWebhooks } from './modules/webhooks/webhooks.service';
import { webhooksRouter } from './modules/webhooks/webhooks.routes';
import { v1Router } from './modules/api/v1.routes';
import { providerRouter } from './modules/partners/linkRequests.routes';
import { createLinkRequests } from './modules/partners/linkRequests.service';
import { createPartners } from './modules/partners/partners.service';
import { partnerRouter } from './modules/partners/statement.routes';
import { createPartnerStatement } from './modules/partners/statement.service';
import { createAnnulments } from './modules/sequences/annulment.service';
import { certificationRouter, isSetUpload } from './modules/certification/certification.routes';
import { createAutomatedCertification } from './modules/certification/automatedCertification';
import { createCertificationFacts } from './modules/certification/certificationFacts';
import { createCertification } from './modules/certification/certification.service';
import { createEmbedSessions } from './modules/embed/embedSessions';
import { embedHandlers, embedRouter } from './modules/embed/embed.routes';
import { createCertificationAutomation } from './modules/certification/certificationAutomation';
import { createPortalClient } from './modules/certification/portalClient';
import { createSimulation } from './modules/certification/simulation';
import { createOnboarding } from './modules/onboarding/onboarding.service';
import { onboardingRouter } from './modules/onboarding/onboarding.routes';
import { createContingencies } from './modules/contingency/contingency.service';
import { contingenciesRouter } from './modules/contingency/contingency.routes';
import { createInvoicing } from './modules/documents/invoicing.service';
import { createIssuing } from './modules/documents/issuing.service';
import { createEcfSigning } from './modules/ecf/ecfSigning';
import { healthRouter } from './modules/health/health.routes';
import { meRouter } from './modules/me/me.routes';
import type { Monitoring } from './modules/monitoring/monitoring.service';
import type { RequestMetrics } from './modules/monitoring/requestMetrics';
import { platformRouter } from './modules/platform/platform.routes';
import { createApprovals } from './modules/receiving/approvals.service';
import { peerRouter } from './modules/receiving/peer.routes';
import { createPeerClient } from './modules/receiving/peerClient';
import { receivedRouter } from './modules/receiving/received.routes';
import { createPeerReceiver } from './modules/receiving/receiver.service';
import { createPlatformAuthService } from './modules/platform/platformAuth.service';
import { recordPlatformAudit } from './modules/platform/platformAudit';
import { createBillingReads } from './modules/billing/billing.reads';
import { billingRouter } from './modules/billing/billing.routes';
import { publicRouter } from './modules/billing/public.routes';
import { createCharges } from './modules/billing/charges.service';
import { createLocks } from './modules/billing/locks';
import { createPartnerCustomers } from './modules/billing/partnerCustomers';
import { createTransfers } from './modules/billing/transfers.service';
import { createPayments } from './modules/billing/payments.service';
import {
  collectionsRouter,
  handyPayWebhookRouter,
  isHandyPayWebhook,
  WEBHOOK_PATH,
} from './modules/collections/collections.routes';
import { createCollections } from './modules/collections/collections.service';
import { createCollectionDiagnostics } from './modules/collections/diagnostics';
import { keyMode } from './modules/collections/handypay.client';
import type { CollectionProvider } from './modules/collections/provider';
import { createIssuerResolver } from './modules/billing/issuer';
import { incomeHandlers } from './modules/billing/income.routes';
import { createPlatformOrganizationsService } from './modules/platform/platformOrganizations.service';
import { PlatformUser } from './modules/platform/platformUser.model';
import { requirePermission } from './modules/roles/permissions';
import { permissionsRouter } from './modules/roles/permissions.routes';
import { requireApiAccess } from './modules/organizations/apiAccess';
import { organizationSettingsRouter } from './modules/organizations/organizationSettings.routes';
import { sequencesRouter } from './modules/sequences/sequences.routes';
import { createSequences } from './modules/sequences/sequences.service';
import { createTeam } from './modules/users/team.service';
import { usersRouter } from './modules/users/users.routes';
import { createTransmission } from './modules/transmission/transmission.service';
import { User } from './modules/users/user.model';
import { tenantFromSession } from './tenancy/organizationResolution';

/** Browser-facing routes; the frontend forwards `/api/*` on every surface's host here. */
export const API_PREFIX = '/api';

export type AppConfig = Pick<
  Env,
  | 'TRUST_PROXY'
  | 'DGII_ENVIRONMENT'
  | 'DGII_DIRECTORY_RNC'
  | 'APP_ORIGIN'
  | 'ADMIN_ORIGIN'
  | 'MARKETING_ORIGIN'
  | 'EDGE_SECRET'
  | 'TOTP_ENCRYPTION_KEY'
  | 'CONTACT_NOTIFICATION_EMAIL'
  | 'TURNSTILE_SECRET_KEY'
  | 'HANDYPAY_API_KEY'
  | 'HANDYPAY_WEBHOOK_SECRET'
  | 'SUBSCRIPTION_ENFORCEMENT'
  | 'BILLING_ISSUER_ANY_ENVIRONMENT'
>;

/** External services and the clock, injected so tests can stand them in. */
export interface AppDependencies {
  /** Operations monitoring: the console's view of it, and the traffic it measures. */
  monitoring: Pick<Monitoring, 'snapshot'>;
  metrics: Pick<RequestMetrics, 'middleware'>;
  pingMongo: () => Promise<boolean>;
  emailSender: EmailSender;
  /** The KMS master key that signing certificates' private keys are encrypted under. */
  dataKeys: DataKeyProvider;
  /** Where the polling job and the routes meet: what the status streams tell the dashboards. */
  documentEvents: DocumentEvents;
  now: () => Date;
  /** HandyPay, when card collection is on; absent otherwise. Injected in tests. */
  collectionProvider?: CollectionProvider;
  /** How DGII is called: injected in tests, the global `fetch` otherwise. */
  fetch?: typeof fetch;
  /** The person check on public forms: built from `TURNSTILE_SECRET_KEY` unless injected (tests). */
  turnstile?: Turnstile;
}

/**
 * The routes of one signed-in surface: unsafe requests must come from that surface's origin
 * (CSRF), and only a session opened on that surface is recognized (BILLINGSOFT_ARCHITECTURE.md
 * §5.2). Ends in a 404, so a request never falls through to another surface's routes.
 */
function surfaceRouter(
  origin: string,
  surface: SessionSurface,
  now: () => Date,
  mount: (router: Router) => void,
): Router {
  const router = Router();
  router.use(csrfGuard(origin), cookieParser(), loadSession(surface, now));
  mount(router);
  router.use(notFound);
  return router;
}

/** Builds the Express app without listening, so tests can drive it with supertest. */
export function createApp(
  config: AppConfig,
  logger: Logger,
  dependencies: AppDependencies,
): express.Express {
  const { emailSender, dataKeys, documentEvents, now } = dependencies;
  const app = express();

  app.set('trust proxy', config.TRUST_PROXY);
  app.disable('x-powered-by');
  app.use(pinoHttp({ logger }));
  app.use(dependencies.metrics.middleware);
  app.use(helmet());
  // Small bodies everywhere but a data set's upload, which its own router reads after the
  // permission check (modules/certification/certification.routes.ts).
  const smallJson = express.json({ limit: '100kb' });
  // ...and HandyPay's webhook, whose signature is over the exact bytes it sent.
  app.use((req, res, next) =>
    isSetUpload(req) || isHandyPayWebhook(req) ? next() : smallJson(req, res, next),
  );

  // Public and outside the edge check: Render's health check calls it directly.
  app.use(
    API_PREFIX,
    healthRouter({
      pingMongo: dependencies.pingMongo,
      dgiiEnvironment: config.DGII_ENVIRONMENT,
    }),
  );

  const totpSecrets = createSecretBox(config.TOTP_ENCRYPTION_KEY);
  const auth = createAuthService({
    emailSender,
    logger,
    appOrigin: config.APP_ORIGIN,
    totpSecrets,
  });
  const platformAuth = createPlatformAuthService({ logger, totpSecrets });
  const twoFactor = createTwoFactorService(totpSecrets);
  // What BillingSoft charges its Organizations (§4.6), issuing from the company's own Organization.
  const billingIssuer = createIssuerResolver({
    rnc: config.DGII_DIRECTORY_RNC,
    anyEnvironment: config.BILLING_ISSUER_ANY_ENVIRONMENT === 'true',
    logger,
    now,
  });
  const subscriptions = createSubscriptions({ logger, now, issuer: billingIssuer });
  // What an Organization may issue: nothing unpaid, and no more transactions than it paid for.
  const entitlements = createEntitlements({
    logger,
    now,
    emailSender,
    appOrigin: config.APP_ORIGIN,
    issuer: billingIssuer,
    enforced: config.SUBSCRIPTION_ENFORCEMENT === 'true',
  });
  const billingCharges = createCharges({
    logger,
    now,
    emailSender,
    appOrigin: config.APP_ORIGIN,
  });
  // What a partner owes for a customer it adds part-way through its cycle, and telling it.
  const partnerCustomers = createPartnerCustomers({
    logger,
    now,
    emailSender,
    appOrigin: config.APP_ORIGIN,
  });
  const billingReads = createBillingReads({ issuer: billingIssuer, logger, now });
  const partnerStatements = createPartnerStatement({ logger, now });
  const team = createTeam({
    logger,
    emailSender,
    appOrigin: config.APP_ORIGIN,
    subscriptions,
    now,
  });
  const invitations = createInvitations({ logger, subscriptions, now });
  const turnstile =
    dependencies.turnstile ??
    createTurnstile({
      secret: config.TURNSTILE_SECRET_KEY,
      logger,
      fetch: dependencies.fetch,
    });
  const certificateCustody = createCertificateCustody({ dataKeys, logger, now });

  // Issuing and sending documents (implementation plans 2–6), each Organization with its own DGII
  // session, in the DGII environment it is certified against.
  const webhooks = createWebhooks({ secrets: totpSecrets, logger, now });
  const apiKeys = createApiKeys({ logger, now });
  const sequences = createSequences({ logger, now, events: webhooks });
  const ecfSigning = createEcfSigning({ custody: certificateCustody, now });
  const issuing = createIssuing({
    sequences,
    ecfSigning,
    logger,
    now,
    entitlements,
  });
  const dgiiClients = createDgiiClients({
    custody: certificateCustody,
    now,
    fetch: dependencies.fetch,
  });
  const directory = createDirectory({ clients: dgiiClients, logger, now });
  const transmission = createTransmission({
    clients: dgiiClients,
    logger,
    now,
    events: webhooks,
    documentEvents,
  });
  const certificationFacts = createCertificationFacts({ logger, now });
  const onboarding = createOnboarding({ sequences, certificationFacts, logger, now });
  const contingencies = createContingencies({ transmission, logger, now, events: webhooks });
  const invoicing = createInvoicing({ issuing, contingencies, transmission, logger, now });
  const billingPayments = createPayments({
    logger,
    now,
    emailSender,
    appOrigin: config.APP_ORIGIN,
    issuer: billingIssuer,
    invoicing,
    events: webhooks,
  });
  // Paying by bank transfer: an operator confirms it by hand; one not confirmed in time is locked.
  const billingLocks = createLocks({
    logger,
    now,
    emailSender,
    appOrigin: config.APP_ORIGIN,
  });
  const billingTransfers = createTransfers({
    logger,
    now,
    emailSender,
    appOrigin: config.APP_ORIGIN,
    charges: billingCharges,
    payments: billingPayments,
    endCardSubscription: (organizationId, by) => collections.cancel(organizationId, by),
  });
  // Card collection through HandyPay (docs/HANDYPAY_INTEGRATION_PLAN.md); without a provider, off.
  const collections = createCollections({
    logger,
    now,
    emailSender,
    appOrigin: config.APP_ORIGIN,
    provider: dependencies.collectionProvider,
    ...(config.HANDYPAY_API_KEY && { apiKeyMode: keyMode(config.HANDYPAY_API_KEY) }),
    payments: billingPayments,
    issuer: billingIssuer,
  });
  const collectionDiagnostics = createCollectionDiagnostics({
    logger,
    now,
    provider: dependencies.collectionProvider,
    ...(config.HANDYPAY_API_KEY && { apiKeyMode: keyMode(config.HANDYPAY_API_KEY) }),
    issuer: billingIssuer,
    enforced: config.SUBSCRIPTION_ENFORCEMENT === 'true',
  });
  // Price changes for Organizations already subscribed: told in advance, confirmed by each.
  const priceChanges = createPriceChanges({
    logger,
    now,
    emailSender,
    appOrigin: config.APP_ORIGIN,
    ...(collections.enabled() && {
      stopRenewal: (organizationId, by) => collections.cancel(organizationId, by),
    }),
  });
  const certification = createCertification({
    ecfSigning,
    custody: certificateCustody,
    clients: dgiiClients,
    sequences,
    simulation: createSimulation({ invoicing, transmission }),
    logger,
    now,
  });
  const certificationAutomation = createCertificationAutomation({
    portal: createPortalClient({ fetch: dependencies.fetch }),
    sets: certification,
    secrets: totpSecrets,
    custody: certificateCustody,
    events: webhooks,
    logger,
    now,
  });
  const automatedCertification = createAutomatedCertification({
    certification,
    automation: certificationAutomation,
  });
  const organizations = createPlatformOrganizationsService({
    logger,
    auth,
    events: webhooks,
    subscriptions,
    certification,
    statements: partnerStatements,
    endCardSubscription: (organizationId, by) => collections.cancel(organizationId, by),
    requireNotCharging: (organizationId) => collections.requireNotCharging(organizationId),
  });
  const partners = createPartners({
    logger,
    billing: partnerCustomers,
    facts: certificationFacts,
    now,
  });
  // Linking an Organization that already exists to a partner, approved by its owner.
  const linkRequests = createLinkRequests({
    logger,
    now,
    emailSender,
    appOrigin: config.APP_ORIGIN,
    issuer: billingIssuer,
    billing: partnerCustomers,
    collections,
  });
  const certificates = certificateHandlers(certificateCustody, logger, now, webhooks);
  const embedSessions = createEmbedSessions({ appOrigin: config.APP_ORIGIN, now });
  // Commercial approval of received documents (implementation plan 7.2).
  const approvals = createApprovals({
    custody: certificateCustody,
    clients: dgiiClients,
    directory,
    peers: createPeerClient({ fetch: dependencies.fetch }),
    logger,
    now,
  });

  // Everything else under /api is the browser API (BILLINGSOFT_ARCHITECTURE.md §5.2): only via the
  // frontend, rate-limited per client, then split by the surface each route serves.
  const browserApi = Router();
  browserApi.use(requireEdgeSecret(config.EDGE_SECRET));
  browserApi.use(globalRateLimit());

  // What BillingSoft publishes without a session: its plans and their prices, to every site.
  browserApi.use('/public', publicRouter());

  // billingsoft.net: the contact form and the free-trial sign-up, the only things the public site
  // calls. Each answers to the marketing origin alone, and to nothing but itself.
  const marketingEndpoint = (endpoint: Router): Router => {
    const router = Router();
    router.use(csrfGuard(config.MARKETING_ORIGIN));
    router.use(endpoint);
    router.use(notFound);
    return router;
  };
  browserApi.use(
    '/contact',
    marketingEndpoint(
      contactRouter({
        emailSender,
        logger,
        turnstile,
        notificationEmail: config.CONTACT_NOTIFICATION_EMAIL,
      }),
    ),
  );
  browserApi.use(
    '/signup',
    marketingEndpoint(signupRouter(createSignup({ logger, auth, now }), turnstile)),
  );

  // admin.billingsoft.net: platform operators only.
  browserApi.use(
    '/platform',
    surfaceRouter(config.ADMIN_ORIGIN, 'platform', now, (router) => {
      router.use(
        '/me/totp',
        requireOperator,
        twoFactorRouter({
          twoFactor,
          model: PlatformUser,
          identify: async (req) => {
            const operator = await PlatformUser.findById(req.operator!.platformUserId, {
              email: 1,
            });
            return { id: operator!._id, email: operator!.email };
          },
          onChange: (actorId, change) =>
            recordPlatformAudit({ actorId, action: `platform.totp_${change}` }, logger),
          now,
        }),
      );
      router.use(
        platformRouter({
          platformAuth,
          organizations,
          contingencies,
          onboarding,
          monitoring: dependencies.monitoring,
          billing: billingRouter({
            logger,
            now,
            charges: billingCharges,
            payments: billingPayments,
            collections,
            diagnostics: collectionDiagnostics,
            priceChanges,
            transfers: billingTransfers,
            locks: billingLocks,
            reads: billingReads,
            issuer: billingIssuer,
          }),
          now,
        }),
      );
    }),
  );

  // app.billingsoft.net: Organization users.
  browserApi.use(
    surfaceRouter(config.APP_ORIGIN, 'tenant', now, (router) => {
      router.use('/auth', authRouter(auth, invitations, turnstile, now));
      router.use(
        '/me/totp',
        requireAuth,
        twoFactorRouter({
          twoFactor,
          model: User,
          identify: async (req) => {
            const user = await User.findById(req.user!.userId, { email: 1 });
            return { id: user!._id, email: user!.email };
          },
          onChange: (userId, change) => {
            logger.info(
              { audit: `totp_${change}`, userId: String(userId) },
              'Two-step verification',
            );
            return Promise.resolve();
          },
          now,
        }),
      );
      router.use('/me', meRouter(auth));
      router.use(
        '/permissions',
        requireAuth,
        tenantFromSession,
        requirePermission('billing.roles'),
        permissionsRouter(),
      );
      router.use(
        '/certificates',
        requireAuth,
        tenantFromSession,
        requirePermission('billing.certificates.manage'),
        certificatesRouter(certificates),
      );
      router.use(
        '/certification',
        requireAuth,
        tenantFromSession,
        requirePermission('billing.certification.manage'),
        certificationRouter(certification, automatedCertification),
      );
      // The embeddable component's own front door (§6.5): a token, not a session.
      router.use(
        '/embed',
        embedRouter({
          sessions: embedSessions,
          certificates,
          certification,
          automated: automatedCertification,
        }),
      );
      router.use(
        '/dashboard',
        requireAuth,
        tenantFromSession,
        dashboardRouter(sequences, contingencies, now),
      );
      router.use(
        '/organization',
        requireAuth,
        tenantFromSession,
        organizationSettingsRouter(logger),
      );
      router.use('/onboarding', requireAuth, tenantFromSession, onboardingRouter(onboarding));
      router.use(
        '/api-keys',
        requireAuth,
        tenantFromSession,
        requireApiAccess,
        apiKeysRouter(apiKeys, now),
      );
      router.use(
        '/webhook',
        requireAuth,
        tenantFromSession,
        requireApiAccess,
        webhooksRouter(webhooks),
      );
      router.use('/users', requireAuth, tenantFromSession, usersRouter(team));
      router.use(
        '/subscription',
        requireAuth,
        tenantFromSession,
        subscriptionRouter(
          subscriptions,
          collectionsRouter({
            collections,
            subscriptions,
            transfers: billingTransfers,
            logger,
            now,
          }),
          createCancellationRequests({
            logger,
            now,
            emailSender,
            appOrigin: config.APP_ORIGIN,
            issuer: billingIssuer,
          }),
          createCustomPlanRequests({
            logger,
            now,
            emailSender,
            appOrigin: config.APP_ORIGIN,
            issuer: billingIssuer,
          }),
          billingTransfers,
        ),
      );
      router.use(
        '/partner',
        requireAuth,
        tenantFromSession,
        partnerRouter(partnerStatements, partners),
      );
      router.use('/provider', requireAuth, tenantFromSession, providerRouter(linkRequests));
      router.use(
        '/contingencies',
        requireAuth,
        tenantFromSession,
        contingenciesRouter(contingencies),
      );
      router.use('/customers', requireAuth, tenantFromSession, customersRouter());
      router.use('/sequences', requireAuth, tenantFromSession, sequencesRouter(sequences));
      router.use('/invoices', requireAuth, tenantFromSession, invoicesRouter(invoicing));
      router.use(
        '/documents',
        requireAuth,
        tenantFromSession,
        documentsRouter(invoicing, documentEvents),
      );
      router.use('/received', requireAuth, tenantFromSession, receivedRouter(approvals));
    }),
  );
  app.use(API_PREFIX, browserApi);

  // The public API, straight to api.billingsoft.net (implementation plan 11.1).
  app.use(
    '/v1',
    v1Router({
      invoicing,
      transmission,
      annulments: createAnnulments({
        clients: dgiiClients,
        custody: certificateCustody,
        logger,
        now,
      }),
      directory,
      sequences,
      onboarding,
      approvals,
      webhooks,
      partners,
      linkRequests,
      certificates,
      certification: { facts: certificationFacts, automated: automatedCertification },
      embed: embedHandlers(embedSessions, logger),
      statements: partnerStatements,
      subscriptions,
      income: incomeHandlers(billingIssuer),
      now,
    }),
  );

  // HandyPay's webhook, straight to the API: authenticated by its signature, not by a session.
  if (config.HANDYPAY_WEBHOOK_SECRET && dependencies.collectionProvider) {
    app.use(
      WEBHOOK_PATH,
      handyPayWebhookRouter({ collections, secret: config.HANDYPAY_WEBHOOK_SECRET, logger }),
    );
  }

  // Other taxpayers' systems, straight to api.billingsoft.net (implementation plan 7.1).
  app.use(
    '/fe',
    peerRouter(createPeerReceiver({ custody: certificateCustody, logger, now, events: webhooks })),
  );

  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}
