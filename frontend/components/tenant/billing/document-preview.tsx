'use client';

import { formatAmount, LEGAL_TIP_RATE, type DocumentPreview } from '@billingsoft/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useFormContext, useWatch, type FieldValues } from 'react-hook-form';
import type { z } from 'zod';
import { api, errorMessage } from '@/lib/api';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { cn } from '@/lib/utils';

/** How long the form rests before the API is asked what it comes to. */
const PREVIEW_DELAY_MS = 400;

/**
 * What the document being typed would state, asked of the API as it is typed (the same rules and
 * arithmetic that issue it): the totals are the API's, never the browser's. `send` previews the
 * parsed request; nothing is asked until the form validates.
 */
export function DocumentPreviewCard<Output>({
  schema,
  send,
}: {
  schema: z.ZodType<Output>;
  send: (request: Output) => Promise<{ preview: DocumentPreview }>;
}) {
  const t = useTranslations('tenant.documentForm.preview');
  const tEcf = useTranslations('ecf');
  const { control } = useFormContext<FieldValues>();
  const values = useDebouncedValue(useWatch({ control }), PREVIEW_DELAY_MS);
  const parsed = schema.safeParse(values);
  const preview = useQuery({
    queryKey: ['document-preview', parsed.success ? parsed.data : null],
    queryFn: () => send(parsed.data!),
    enabled: parsed.success,
    placeholderData: keepPreviousData,
    retry: false,
  });

  const shown = parsed.success && !preview.error ? preview.data?.preview : undefined;
  const totals = shown?.totals;
  const adjustments = shown?.adjustments;
  const other = shown?.otherCurrency;
  type Row = [label: string, amount: string | undefined, other?: string | undefined];
  /** The rows of the totals, as a document states them; what it does not have is left out. */
  const rows: Row[] = totals
    ? [
        ...(adjustments ?? []).map(({ kind, description, amount }, index): Row => [
          `${tEcf(`adjustmentKinds.${kind}`)}: ${description}`,
          amount,
          other?.adjustments[index]?.amount,
        ]),
        [t('taxed'), totals.taxed, other?.totals.taxed],
        [t('exempt'), totals.exempt, other?.totals.exempt],
        [t('itbis'), totals.itbis, other?.totals.itbis],
        [t('legalTip', { rate: LEGAL_TIP_RATE }), totals.legalTip, other?.totals.legalTip],
      ]
    : [];

  return (
    <section aria-live="polite" className="flex flex-col gap-2 rounded-xl border bg-card p-6">
      <h2 className="font-semibold">{t('title')}</h2>
      {!parsed.success ? (
        <p className="text-sm text-muted-foreground">{t('incomplete')}</p>
      ) : preview.error ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(preview.error, t('failed'))}
        </p>
      ) : totals ? (
        <dl
          className={cn(
            'grid gap-x-6 gap-y-1 text-sm',
            other ? 'max-w-md grid-cols-[1fr_auto_auto]' : 'max-w-sm grid-cols-[1fr_auto]',
          )}
        >
          {rows
            .filter((row): row is Row & [string, string] => row[1] !== undefined)
            .map(([label, amount, otherAmount]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="text-right tabular-nums">{formatAmount(amount)}</dd>
                {other && (
                  <dd className="text-right text-muted-foreground tabular-nums">
                    {otherAmount !== undefined && formatAmount(otherAmount)}
                  </dd>
                )}
              </div>
            ))}
          <dt className="pt-1 font-semibold">{t('total')}</dt>
          <dd className="pt-1 text-right font-semibold tabular-nums">
            DOP {formatAmount(totals.total)}
          </dd>
          {other && (
            <dd className="pt-1 text-right font-semibold tabular-nums">
              {other.code} {formatAmount(other.totals.total)}
            </dd>
          )}
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">{t('calculating')}</p>
      )}
    </section>
  );
}
