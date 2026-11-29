'use client';

import type { TransferInstructionsResponse } from '@billingsoft/shared';
import { useTranslations } from 'next-intl';

/**
 * Where to send the money and where to send the receipt, as an operator wrote it in the billing
 * settings: the bank and account to transfer to, and the mobile number the receipt goes to so the
 * transfer can be confirmed.
 */
export function TransferInstructions({ data }: { data: TransferInstructionsResponse }) {
  const t = useTranslations('subscription.transfer');
  return (
    <section className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-4 text-sm">
      <h3 className="font-semibold">{t('where')}</h3>
      <p className="whitespace-pre-line">{data.instructions}</p>
      {data.receiptPhone && <p>{t('receipt', { phone: data.receiptPhone })}</p>}
    </section>
  );
}
