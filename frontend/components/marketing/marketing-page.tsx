import type { Locale } from '@billingsoft/shared';
import { Menu } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Logo } from '@/components/brand/logo';
import { CONTAINER, Eyebrow } from '@/components/marketing/section';
import { Button } from '@/components/ui/button';
import { API_DOCS_URL } from '@/lib/api-docs';
import { marketingPath, type MarketingPage as Page } from '@/lib/marketing-routes';
import { loadSurfaceOrigins } from '@/lib/surfaces';
import { cn } from '@/lib/utils';

const { tenant } = loadSurfaceOrigins();

const NAV_PAGES = ['product', 'pricing', 'about', 'contact'] as const satisfies readonly Page[];

const linkClass =
  'rounded-md px-3 py-2 text-sm font-medium outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-[current=page]:text-primary-deep';

/**
 * Every marketing page's frame: header (navigation, the same page in the other language, sign-in
 * and the demo request), the page's content, and the footer. Fully server-rendered: the mobile
 * menu is a native disclosure, so these static pages ship no JavaScript for navigation.
 */
export async function MarketingPage({
  page,
  locale,
  children,
}: {
  page: Page;
  locale: Locale;
  children: ReactNode;
}) {
  const t = await getTranslations({ locale, namespace: 'marketing' });
  const otherLocale: Locale = locale === 'es' ? 'en' : 'es';
  const href = (target: Page) => marketingPath(target, locale);

  const navLinks = NAV_PAGES.map((target) => (
    <Link
      key={target}
      href={href(target)}
      aria-current={target === page ? 'page' : undefined}
      className={linkClass}
    >
      {t(`nav.${target}`)}
    </Link>
  ));
  const languageLink = (
    <a
      href={marketingPath(page, otherLocale)}
      hrefLang={otherLocale}
      lang={otherLocale}
      aria-label={t('nav.otherLanguageLabel')}
      className={linkClass}
    >
      {t('nav.otherLanguage')}
    </a>
  );

  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#contenido"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-card focus:p-3"
      >
        {t('skipToContent')}
      </a>
      <header className="sticky top-0 z-40 border-b bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/80">
        <div className={cn(CONTAINER, 'flex h-16 items-center justify-between gap-4')}>
          <Link
            href={href('home')}
            className="rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <Logo />
          </Link>
          <nav aria-label={t('nav.menu')} className="hidden items-center gap-1 lg:flex">
            {navLinks}
          </nav>
          <div className="hidden items-center gap-2 lg:flex">
            {languageLink}
            <a href={tenant} className={linkClass}>
              {t('nav.signIn')}
            </a>
            <Button asChild className="h-11 px-5">
              <Link href={href('contact')}>{t('nav.requestDemo')}</Link>
            </Button>
          </div>
          {/* Keyed by page: a new page starts with the menu closed. */}
          <details key={page} className="group relative lg:hidden">
            <summary className="flex size-11 cursor-pointer list-none items-center justify-center rounded-md hover:bg-accent [&::-webkit-details-marker]:hidden">
              <Menu className="size-5" aria-hidden />
              <span className="sr-only">{t('nav.menu')}</span>
            </summary>
            <nav
              aria-label={t('nav.menu')}
              className="absolute right-0 z-40 mt-2 flex w-64 flex-col gap-1 rounded-xl border bg-card p-2 shadow-lg"
            >
              {navLinks}
              {languageLink}
              <a href={tenant} className={linkClass}>
                {t('nav.signIn')}
              </a>
              <Button asChild className="mt-1 h-11">
                <Link href={href('contact')}>{t('nav.requestDemo')}</Link>
              </Button>
            </nav>
          </details>
        </div>
      </header>

      <main id="contenido" className="flex-1">
        {children}
      </main>

      <footer className="bg-inverse text-inverse-foreground">
        <div className={cn(CONTAINER, 'grid gap-10 py-14 sm:grid-cols-2 lg:grid-cols-5')}>
          <div className="flex flex-col gap-4 lg:col-span-2">
            <Logo tone="reversed" />
            <p className="max-w-xs text-sm text-inverse-muted-foreground">{t('footer.tagline')}</p>
          </div>
          <FooterColumn title={t('footer.product')}>
            <FooterLink href={href('product')}>{t('nav.product')}</FooterLink>
            <FooterLink href={href('pricing')}>{t('nav.pricing')}</FooterLink>
            <FooterLink href={API_DOCS_URL}>{t('footer.apiDocs')}</FooterLink>
          </FooterColumn>
          <FooterColumn title={t('footer.company')}>
            <FooterLink href={href('about')}>{t('nav.about')}</FooterLink>
            <FooterLink href={href('contact')}>{t('nav.contact')}</FooterLink>
            <FooterLink href={tenant}>{t('nav.signIn')}</FooterLink>
          </FooterColumn>
          <FooterColumn title={t('footer.legal')}>
            <FooterLink href={href('terms')}>{t('footer.terms')}</FooterLink>
            <FooterLink href={href('privacy')}>{t('footer.privacy')}</FooterLink>
          </FooterColumn>
        </div>
        <div className="border-t border-white/10">
          <div
            className={cn(
              CONTAINER,
              'flex flex-col gap-2 py-6 text-sm text-inverse-muted-foreground sm:flex-row sm:justify-between',
            )}
          >
            <p>{t('footer.rights', { year: new Date().getFullYear() })}</p>
            <p>{t('footer.madeIn')}</p>
          </div>
        </div>
      </footer>
    </div>
  );
}

function FooterColumn({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold text-highlight">{title}</h2>
      <ul className="flex flex-col">{children}</ul>
    </div>
  );
}

function FooterLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <li>
      <Link
        href={href}
        className="inline-flex min-h-11 items-center text-sm text-inverse-muted-foreground underline-offset-4 outline-none hover:text-inverse-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-highlight/60"
      >
        {children}
      </Link>
    </li>
  );
}

/**
 * A marketing page's opening: its eyebrow, heading and lead, over the logo's leaf drawn large and
 * faint. `children` follow the lead (the product page's in-page navigation).
 */
export function PageIntro({
  eyebrow,
  title,
  lead,
  children,
}: {
  eyebrow: string;
  title: string;
  lead: string;
  children?: ReactNode;
}) {
  return (
    <section className="relative overflow-hidden border-b bg-card">
      <div
        aria-hidden
        className="absolute top-10 -right-40 hidden size-[26rem] leaf bg-secondary sm:block"
      />
      <div
        aria-hidden
        className="absolute top-6 right-64 hidden size-20 leaf bg-highlight/40 lg:block"
      />
      <div className={cn(CONTAINER, 'relative flex flex-col gap-5 py-16 sm:py-24')}>
        <Eyebrow>{eyebrow}</Eyebrow>
        <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
          {title}
        </h1>
        <p className="max-w-2xl text-lg text-pretty text-muted-foreground">{lead}</p>
        {children}
      </div>
    </section>
  );
}
