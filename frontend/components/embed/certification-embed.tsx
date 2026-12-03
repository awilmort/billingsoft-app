'use client';

import {
  certificationProcessOf,
  type ActiveCertificate,
  type EmbedComponent,
  type EmbedTokenResponse,
} from '@billingsoft/shared';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { EmbedProvider } from '@/components/embed/embed-context';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { CertificatePanel } from '@/components/tenant/certificates/certificate-view';
import { useCertificates } from '@/components/tenant/certificates/use-certificates';
import { AutomatedView } from '@/components/tenant/certification/automated-view';
import { useCertification } from '@/components/tenant/certification/use-certification';
import { exchangeEmbedSession, isUnauthenticated, setEmbedToken } from '@/lib/api';
import { accentStyle } from '@/lib/embed-theme';
import { tellFramingPage } from '@/lib/embed-messages';

type Connection =
  | { status: 'connecting' }
  | { status: 'ready'; session: EmbedTokenResponse }
  | { status: 'failed'; reason: 'invalid' | 'ended' };

/**
 * The embeddable certification component (BILLINGSOFT_ARCHITECTURE.md §6.5): the digital certificate
 * and the automated DGII certification, for the customer of software that keeps its customers on
 * its own pages. The page's URL carries a one-time secret in its fragment; the page trades it for a
 * token (kept in memory) and talks to the API with it. `origin` is the page that frames this one:
 * it alone is told what happens here.
 */
export function CertificationEmbed({ origin, locale }: { origin?: string; locale: string }) {
  const t = useTranslations('embed');
  const [connection, setConnection] = useState<Connection>({ status: 'connecting' });
  const started = useRef(false);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    // Strict mode runs this twice: the secret works once, so it is traded once.
    if (started.current) return;
    started.current = true;
    const secret = window.location.hash.slice(1);
    // The secret stays out of the address bar and the history from here on.
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    const exchange = secret
      ? exchangeEmbedSession({ secret, origin })
      : Promise.reject(new Error('The page was opened without a session.'));
    exchange.then(
      (session) => {
        setEmbedToken(session.token);
        setConnection({ status: 'ready', session });
        tellFramingPage(origin, 'ready');
      },
      () => setConnection({ status: 'failed', reason: 'invalid' }),
    );
  }, [origin]);

  if (connection.status === 'connecting') {
    return <p className="p-6 text-muted-foreground">{t('connecting')}</p>;
  }
  if (connection.status === 'failed') {
    return <Notice message={t(connection.reason)} />;
  }
  return (
    <ConnectedEmbed
      session={connection.session}
      origin={origin}
      onEnded={() => {
        setEmbedToken(undefined);
        tellFramingPage(origin, 'expired');
        setConnection({ status: 'failed', reason: 'ended' });
      }}
    />
  );
}

function Notice({ message }: { message: string }) {
  return (
    <p role="alert" className="m-6 rounded-lg border border-destructive/40 bg-destructive/5 p-4">
      {message}
    </p>
  );
}

/** What the session was made to show, in the look it asked for, with the page's height told. */
function ConnectedEmbed({
  session,
  origin,
  onEnded,
}: {
  session: EmbedTokenResponse;
  origin: string | undefined;
  onEnded: () => void;
}) {
  const t = useTranslations('embed');
  const content = useRef<HTMLDivElement>(null);
  const shows = (component: EmbedComponent) => session.components.includes(component);

  useEffect(() => {
    const element = content.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      tellFramingPage(origin, 'resize', { height: Math.ceil(entry!.contentRect.height) }),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [origin]);

  return (
    <EmbedProvider value={{ embedded: true }}>
      <div
        ref={content}
        style={accentStyle(session.accentColor)}
        className="flex flex-col gap-8 bg-background p-4 text-foreground sm:p-6"
      >
        <h1 className="sr-only">{t('title')}</h1>
        {session.returnUrl && (
          <a
            href={session.returnUrl}
            rel="noopener noreferrer"
            className="self-start text-sm text-primary-deep underline underline-offset-4"
          >
            {t('back')}
          </a>
        )}
        {shows('certificate') && <CertificateSection origin={origin} onEnded={onEnded} />}
        {shows('certification') && <CertificationSection origin={origin} onEnded={onEnded} />}
      </div>
    </EmbedProvider>
  );
}

/** The certificate, telling the framing page when a new one was accepted. */
function CertificateSection({
  origin,
  onEnded,
}: {
  origin: string | undefined;
  onEnded: () => void;
}) {
  const t = useTranslations('embed');
  const certificates = useCertificates();
  const active = certificates.data?.active;
  const seen = useRef<ActiveCertificate['id'] | null | undefined>(undefined);

  useEffect(() => {
    if (isUnauthenticated(certificates.error)) onEnded();
  }, [certificates.error, onEnded]);

  useEffect(() => {
    if (!certificates.data) return;
    const id = active?.id ?? null;
    // The first reading is what was there already, not an upload.
    if (seen.current !== undefined && seen.current !== id) {
      tellFramingPage(origin, 'uploaded', { state: active?.state });
    }
    seen.current = id;
  }, [certificates.data, active, origin]);

  return (
    <section aria-labelledby="embed-certificate" className="flex flex-col gap-4">
      <h2 id="embed-certificate" className="text-xl font-semibold tracking-tight">
        {t('certificateHeading')}
      </h2>
      {certificates.data ? (
        <CertificatePanel active={certificates.data.active} />
      ) : (
        <QueryStatus isPending={certificates.isPending} error={certificates.error} />
      )}
    </section>
  );
}

/** The automated certification, telling the framing page when it moves. */
function CertificationSection({
  origin,
  onEnded,
}: {
  origin: string | undefined;
  onEnded: () => void;
}) {
  const t = useTranslations('embed');
  const certification = useCertification();
  const state = certification.data;
  const seen = useRef<string>(undefined);

  useEffect(() => {
    if (isUnauthenticated(certification.error)) onEnded();
  }, [certification.error, onEnded]);

  useEffect(() => {
    if (!state) return;
    const { automation } = state;
    const where = `${automation.phase}:${automation.portalStep ?? ''}:${automation.activity ?? ''}`;
    // The first reading is where it already was, not a change.
    if (seen.current !== undefined && seen.current !== where) {
      tellFramingPage(origin, 'progress', {
        process: certificationProcessOf(state.environment, state.started, automation),
      });
    }
    seen.current = where;
  }, [state, origin]);

  return (
    <section aria-labelledby="embed-certification" className="flex flex-col gap-4">
      <h2 id="embed-certification" className="text-xl font-semibold tracking-tight">
        {t('certificationHeading')}
      </h2>
      {state ? (
        <AutomatedView state={state} />
      ) : (
        <QueryStatus isPending={certification.isPending} error={certification.error} />
      )}
    </section>
  );
}
