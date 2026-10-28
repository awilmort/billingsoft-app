import { Rubik } from 'next/font/google';
import type { ReactNode } from 'react';
import '@/app/globals.css';

// The brand's typeface (brand/BRAND.md). Its tabular figures keep amounts aligned in invoice tables.
const rubik = Rubik({
  subsets: ['latin'],
  variable: '--font-rubik',
  display: 'swap',
});

/**
 * The `<html>` every surface renders. Each surface has its own root layout (app/marketing/[locale],
 * app/tenant, app/platform), so each can set its own `lang`.
 */
export function RootDocument({ lang, children }: { lang: string; children: ReactNode }) {
  return (
    <html lang={lang} className={rubik.variable}>
      <body className="min-h-dvh font-sans">{children}</body>
    </html>
  );
}
