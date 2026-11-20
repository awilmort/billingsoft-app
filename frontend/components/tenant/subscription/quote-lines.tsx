'use client';

import type { Quote } from '@billingsoft/shared';
import { useTranslations } from 'next-intl';
import { formatPesos } from '@/lib/money';

/**
 * What a card payment comes to, line by line: the product, the processor's fee, ITBIS, and the total
 * charged to the card — the same amounts the e-CF will state.
 */
export function QuoteLines({ quote }: { quote: Quote }) {
  const t = useTranslations('subscription.quote');
  return (
    <dl className="flex flex-col gap-1.5 rounded-lg border p-4 text-sm">
      {quote.lines.map((line) => (
        <div key={`${line.kind}-${line.description}`} className="flex justify-between gap-4">
          <dt className={line.kind === 'fee' ? 'text-muted-foreground' : undefined}>
            {line.description}
          </dt>
          <dd className="tabular-nums">{formatPesos(line.amount)}</dd>
        </div>
      ))}
      {quote.itbis > 0 && (
        <div className="flex justify-between gap-4 text-muted-foreground">
          <dt>{t('itbis')}</dt>
          <dd className="tabular-nums">{formatPesos(quote.itbis)}</dd>
        </div>
      )}
      <div className="mt-1 flex justify-between gap-4 border-t pt-2 text-base font-semibold">
        <dt>{t('total')}</dt>
        <dd className="tabular-nums">{formatPesos(quote.total)}</dd>
      </div>
    </dl>
  );
}
