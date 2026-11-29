'use client';

import type { Subscription } from '@billingsoft/shared';
import { useTranslations } from 'next-intl';

/** Where a day of the month sits on a track of a month, from the 1st (left) to the 31st (right). */
const positionOf = (day: number) => `${((day - 1) / 30) * 100}%`;

function Track({ label, day, tone }: { label: string; day: number; tone: 'charge' | 'reset' }) {
  const t = useTranslations('subscription.howItWorks');
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground tabular-nums">{t('day', { day })}</span>
      </div>
      {/* The month, as a line: the marker is the day it happens on. Described in words next to it. */}
      <div role="presentation" aria-hidden="true" className="relative h-3 rounded-full bg-muted">
        <span
          className={`absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background ${
            tone === 'charge' ? 'bg-primary' : 'bg-success'
          }`}
          style={{ left: positionOf(day) }}
        />
      </div>
    </div>
  );
}

/**
 * Explains, with the Organization's own dates, that what it pays and what it may issue follow two
 * different calendars: the plan is charged on the day it was bought, and its transactions start
 * again on the 1st of every month. Collapsed until asked for, so it is help and not noise.
 */
export function HowItWorks({ subscription }: { subscription: Subscription }) {
  const t = useTranslations('subscription.howItWorks');
  const chargeDay = subscription.nextChargeOn ? Number(subscription.nextChargeOn.slice(8)) : null;

  return (
    <details className="group rounded-xl border bg-card p-4 text-sm">
      <summary className="cursor-pointer font-medium">{t('title')}</summary>
      <div className="mt-4 flex flex-col gap-5">
        <p className="text-muted-foreground">{t('lead')}</p>
        <div className="flex flex-col gap-4 sm:max-w-md">
          {chargeDay !== null && <Track label={t('charge')} day={chargeDay} tone="charge" />}
          <Track label={t('transactions')} day={1} tone="reset" />
        </div>
        <ul className="flex list-disc flex-col gap-2 pl-5 text-muted-foreground">
          {chargeDay !== null && (
            <li>
              {t('chargeDay', { day: chargeDay })}
              {chargeDay > 28 && ` ${t('shortMonths')}`}
            </li>
          )}
          <li>{t('resetDay')}</li>
          <li>{t('firstMonth')}</li>
          <li>{subscription.prepaid ? t('packs') : t('extras')}</li>
          <li>{t('changePlan')}</li>
        </ul>
      </div>
    </details>
  );
}
