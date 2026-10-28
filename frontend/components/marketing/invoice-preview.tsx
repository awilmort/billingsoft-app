import { formatAmount, type Locale } from '@billingsoft/shared';
import { CircleCheck } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@/components/ui/badge';
import { DOCUMENT_STATUS_VARIANTS } from '@/lib/document-status';

/** The example invoice's lines, in cents so the totals below add up exactly. */
const LINES = [
  { key: 'subscription', quantity: 1, unitPriceCents: 250_000 },
  { key: 'setup', quantity: 1, unitPriceCents: 800_000 },
] as const;

const ITBIS_PERCENT = 18;
const SUBTOTAL = LINES.reduce((sum, line) => sum + line.quantity * line.unitPriceCents, 0);
const ITBIS = (SUBTOTAL * ITBIS_PERCENT) / 100;

const TIMELINE = ['signed', 'sent', 'accepted'] as const;

/** An amount as the dashboard shows it: `DOP 2,500.00`. */
const amount = (cents: number) => `DOP ${formatAmount((cents / 100).toFixed(2))}`;

/**
 * The home page's product picture: a tax-credit invoice as BillingSoft shows it once the DGII
 * accepts it, and the webhook a connected system receives. Built from markup rather than a
 * screenshot, so it stays sharp, translated and in the brand's colors. Illustrative only: assistive
 * technology reads its label, not its made-up figures.
 */
export async function InvoicePreview({ locale }: { locale: Locale }) {
  const t = await getTranslations({ locale, namespace: 'marketing.home.preview' });
  const ecf = await getTranslations({ locale, namespace: 'ecf' });

  return (
    <figure role="img" aria-label={t('label')} className="relative mx-auto w-full max-w-md">
      <div aria-hidden className="absolute -top-8 -right-6 size-40 leaf bg-highlight/50" />
      <div aria-hidden className="absolute -bottom-10 -left-10 size-56 leaf bg-primary/10" />

      <div className="relative overflow-hidden rounded-2xl border bg-card shadow-2xl shadow-primary/15">
        <div className="flex items-start justify-between gap-4 border-b px-5 py-4 sm:px-6">
          <div className="flex flex-col gap-0.5">
            <span className="text-xs font-medium text-muted-foreground">{ecf('types.31')}</span>
            <span className="text-lg font-semibold tabular-nums">E310000000124</span>
          </div>
          <Badge variant={DOCUMENT_STATUS_VARIANTS.accepted}>{ecf('statuses.accepted')}</Badge>
        </div>

        <div className="flex flex-col gap-4 px-5 py-4 text-sm sm:px-6">
          <div className="flex flex-col gap-0.5">
            <span className="text-xs text-muted-foreground">{t('customer')}</span>
            <span className="font-medium">Hotel Ejemplo, S.A.</span>
            <span className="text-muted-foreground tabular-nums">RNC 101000002</span>
          </div>

          <table className="w-full">
            <tbody className="divide-y">
              {LINES.map((line) => (
                <tr key={line.key}>
                  <td className="py-2">{t(`lines.${line.key}`)}</td>
                  <td className="py-2 text-center text-muted-foreground tabular-nums">
                    {t('quantity')} {line.quantity}
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {amount(line.quantity * line.unitPriceCents)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <dl className="flex flex-col gap-1 rounded-lg bg-background px-4 py-3 tabular-nums">
            <div className="flex justify-between text-muted-foreground">
              <dt>{t('subtotal')}</dt>
              <dd>{amount(SUBTOTAL)}</dd>
            </div>
            <div className="flex justify-between text-muted-foreground">
              <dt>{ecf('taxes.itbis18')}</dt>
              <dd>{amount(ITBIS)}</dd>
            </div>
            <div className="flex justify-between pt-1 text-base font-semibold">
              <dt>{t('total')}</dt>
              <dd>{amount(SUBTOTAL + ITBIS)}</dd>
            </div>
          </dl>
        </div>

        <ol className="flex flex-wrap gap-x-4 gap-y-2 border-t bg-background/60 px-5 py-3 text-xs font-medium sm:px-6">
          {TIMELINE.map((step) => (
            <li key={step} className="flex items-center gap-1.5">
              <CircleCheck className="size-4 text-primary" aria-hidden />
              {t(`timeline.${step}`)}
            </li>
          ))}
        </ol>
      </div>

      <div className="relative -mt-4 ml-auto flex w-fit flex-col gap-0.5 rounded-xl bg-inverse px-4 py-3 text-inverse-foreground shadow-lg sm:-mr-8">
        <span className="font-mono text-xs text-highlight">document.accepted</span>
        <span className="text-sm">{t('webhook')}</span>
      </div>
    </figure>
  );
}
