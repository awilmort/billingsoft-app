import { Inter } from 'next/font/google';
import type { ReactNode } from 'react';
import '@/app/globals.css';

// Inter has tabular figures, which keep amounts aligned in invoice tables.
const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

/**
 * The `<html>` every surface renders. Each surface has its own root layout (app/marketing/[locale],
 * app/tenant, app/platform), so each can set its own `lang`.
 */
export function RootDocument({ lang, children }: { lang: string; children: ReactNode }) {
  return (
    <html lang={lang} className={inter.variable}>
      <body className="min-h-dvh font-sans">{children}</body>
    </html>
  );
}
