import { TRIAL_DAYS, type Locale } from '@billingsoft/shared';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { CONTAINER } from '@/components/marketing/section';
import { Button } from '@/components/ui/button';
import { marketingPath, type MarketingPage } from '@/lib/marketing-routes';
import { cn } from '@/lib/utils';

/**
 * The closing call to action of the marketing pages: start the free trial, or see the pricing
 * (except on the pricing page itself, `page`).
 */
export async function CtaBand({ page, locale }: { page: MarketingPage; locale: Locale }) {
  const t = await getTranslations({ locale, namespace: 'marketing.cta' });
  return (
    <section className="bg-background">
      <div className={cn(CONTAINER, 'py-16 sm:py-24')}>
        <div className="relative overflow-hidden rounded-3xl bg-primary px-6 py-12 text-primary-foreground sm:px-12 sm:py-16">
          <div aria-hidden className="absolute -right-20 -bottom-20 size-72 leaf bg-white/10" />
          <div
            aria-hidden
            className="absolute top-10 right-16 hidden size-14 leaf bg-highlight sm:block"
          />
          <div className="relative flex max-w-2xl flex-col gap-4">
            <h2 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
              {t('title')}
            </h2>
            <p className="text-lg text-pretty text-white/90">{t('description')}</p>
            <div className="flex flex-wrap gap-3 pt-2">
              <Button
                asChild
                size="lg"
                className="h-12 bg-white text-primary-deep hover:bg-white/90 focus-visible:ring-white/60"
              >
                <Link href={marketingPath('trial', locale)}>
                  {t('primary', { days: TRIAL_DAYS })}
                </Link>
              </Button>
              {page !== 'pricing' && (
                <Button
                  asChild
                  size="lg"
                  variant="outline"
                  className="h-12 border-white/50 bg-transparent text-white shadow-none hover:bg-white/10 hover:text-white focus-visible:ring-white/60"
                >
                  <Link href={marketingPath('pricing', locale)}>
                    {t('secondary')}
                    <ArrowRight aria-hidden />
                  </Link>
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
