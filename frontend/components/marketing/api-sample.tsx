import type { Locale } from '@billingsoft/shared';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { SAMPLE_INVOICE_HTTP, SAMPLE_INVOICE_RESPONSE } from '@/lib/api-sample';

const preClass = 'overflow-x-auto px-5 py-4 font-mono text-[13px] leading-relaxed';

/** The API call that issues an invoice, and what the API answers, as a terminal-style panel. */
export async function ApiSample({ locale }: { locale: Locale }) {
  const t = await getTranslations({ locale, namespace: 'marketing.apiSample' });
  return (
    <figure className="min-w-0 overflow-hidden rounded-2xl bg-inverse text-inverse-foreground shadow-xl ring-1 ring-white/10">
      <figcaption className="sr-only">{t('label')}</figcaption>
      <PanelHeading>{t('request')}</PanelHeading>
      <pre className={preClass}>
        <code>{SAMPLE_INVOICE_HTTP}</code>
      </pre>
      <PanelHeading>
        {t('response')} <span className="font-mono text-highlight">201 Created</span>
      </PanelHeading>
      <pre className={preClass}>
        <code>{JSON.stringify(SAMPLE_INVOICE_RESPONSE, null, 2)}</code>
      </pre>
    </figure>
  );
}

function PanelHeading({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 border-y border-white/10 bg-white/5 px-5 py-2.5 text-xs font-medium text-inverse-muted-foreground first-of-type:border-t-0">
      {children}
    </p>
  );
}
