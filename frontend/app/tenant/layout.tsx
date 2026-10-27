import type { Metadata } from 'next';
import { connection } from 'next/server';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { QueryProvider } from '@/components/providers/query-provider';
import { RootDocument } from '@/components/root-document';
import { HTML_LANG } from '@/lib/i18n';
import { VIEWPORT } from '@/lib/metadata';

/** app.billingsoft.net: the Organization dashboard. Signed-in content is never indexed. */
export const metadata: Metadata = {
  title: { default: 'BillingSoft', template: '%s · BillingSoft' },
  robots: { index: false, follow: false },
};

export const viewport = VIEWPORT;

export default async function TenantLayout({ children }: { children: ReactNode }) {
  // Rendered per request: the Content-Security-Policy nonce (proxy.ts) only exists in one.
  await connection();
  return (
    <RootDocument lang={HTML_LANG[await getLocale()]}>
      <NextIntlClientProvider>
        <QueryProvider>{children}</QueryProvider>
      </NextIntlClientProvider>
    </RootDocument>
  );
}
