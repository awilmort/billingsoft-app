'use client';

import {
  PARTNER_CUSTOMER_DISCOUNT_PERCENT,
  type PartnerStatement,
  type PartnerStatementResponse,
} from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { formatPesos } from '@/lib/money';
import { DOMINICAN_TIME_ZONE, useCalendarDate } from '@/lib/use-moment';

type Line = PartnerStatement['platform'];

/** A plan's charge as the statement lists it: the amount, and per what it is charged. */
function ChargeCell({ line }: { line: Line }) {
  const t = useTranslations('partnerStatement');
  if (!line.charge) return <span className="text-muted-foreground">{t('quoted')}</span>;
  return (
    <>
      {formatPesos(line.charge.total)}
      <span className="text-muted-foreground"> {t('perMonth')}</span>
    </>
  );
}

/** The month every line's transactions are counted in: the 1st (or the day a plan started in it), to the last day. */
function cycleOf(period: PartnerStatement['period'], format: ReturnType<typeof useFormatter>) {
  const day = (iso: string, offset = 0) =>
    format.dateTime(new Date(new Date(iso).getTime() + offset), {
      day: 'numeric',
      month: 'short',
      timeZone: DOMINICAN_TIME_ZONE,
    });
  return { from: day(period.start), to: day(period.end, -1) };
}

function Row({
  name,
  detail,
  line,
  prorated,
}: {
  name: string;
  detail?: string;
  line: Line;
  /** What a customer added part-way through the previous cycle owes for those days. */
  prorated?: number;
}) {
  const t = useTranslations('partnerStatement');
  const tNames = useTranslations('plans.names');
  const { transactions, overageAmount } = line;
  return (
    <tr>
      <th scope="row" className="px-4 py-3 text-left font-medium">
        {name}
        {detail && (
          <span className="block text-xs font-normal text-muted-foreground">{detail}</span>
        )}
      </th>
      <td className="px-4 py-3">{tNames(line.plan)}</td>
      <td className="px-4 py-3 text-right tabular-nums">
        <ChargeCell line={line} />
        {prorated !== undefined && (
          <span className="block text-xs text-muted-foreground">
            {t('prorated', { amount: formatPesos(prorated) })}
          </span>
        )}
      </td>
      <td className="px-4 py-3 text-right tabular-nums">
        {transactions.included === null
          ? transactions.used
          : `${transactions.used} / ${transactions.included}`}
      </td>
      <td className="px-4 py-3 text-right tabular-nums">
        {overageAmount === null || transactions.extra === 0 ? '—' : formatPesos(overageAmount)}
      </td>
    </tr>
  );
}

/**
 * What a partner is charged: its platform fee and each active customer's plan at the partner's
 * price, in one charge in advance on the day its cycle starts, with the extra transactions of the
 * last month that is over, and what customers added part-way through the cycle owe for the days
 * they had. The table counts this month's transactions, which go on a later charge. The same for
 * the partner, who is billed it, and for the operator who bills it.
 */
export function PartnerStatementView({ statement }: { statement: PartnerStatement }) {
  const t = useTranslations('partnerStatement');
  const format = useFormatter();
  const calendarDate = useCalendarDate();

  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex flex-col gap-1">
        <p className="text-muted-foreground">{t('lead')}</p>
        <p className="text-muted-foreground">{t('cycle', cycleOf(statement.period, format))}</p>
        {statement.nextChargeOn && (
          <p className="text-muted-foreground">
            {t('nextCharge', { date: calendarDate(statement.nextChargeOn) })}
          </p>
        )}
        <p className="flex items-baseline gap-2">
          <span className="text-3xl font-semibold tracking-tight tabular-nums">
            {formatPesos(statement.totals.monthly)}
          </span>
          <span className="text-muted-foreground">{t('perMonth')}</span>
        </p>
      </div>

      {/* Keyboard users can scroll it when the table is wider than the page. */}
      <div
        className="overflow-x-auto rounded-xl border"
        role="region"
        aria-label={t('caption')}
        tabIndex={0}
      >
        <table className="w-full min-w-xl text-left">
          <caption className="sr-only">{t('caption')}</caption>
          <thead className="border-b text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">
                {t('columns.name')}
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                {t('columns.plan')}
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                {t('columns.charge')}
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                {t('columns.transactions')}
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                {t('columns.extra')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            <Row name={t('platform')} detail={t('platformDetail')} line={statement.platform} />
            {statement.customers.map((customer) => (
              <Row
                key={customer.id}
                name={customer.razonSocial}
                detail={customer.externalRef}
                line={customer}
                prorated={customer.prorated}
              />
            ))}
          </tbody>
        </table>
      </div>
      {statement.customers.length === 0 && (
        <p className="text-muted-foreground">{t('noCustomers')}</p>
      )}
      <p className="text-muted-foreground">
        {t('note', { discount: PARTNER_CUSTOMER_DISCOUNT_PERCENT })}
      </p>
    </div>
  );
}

/** The statement, read with `queryFn`: a spinner or the error until it arrives. */
export function PartnerStatementSection({
  queryKey,
  queryFn,
}: {
  queryKey: readonly unknown[];
  queryFn: () => Promise<PartnerStatementResponse>;
}) {
  const t = useTranslations('partnerStatement');
  const query = useQuery({ queryKey, queryFn });
  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card p-6">
      <h2 className="text-lg font-semibold">{t('title')}</h2>
      {query.data ? (
        <PartnerStatementView statement={query.data.statement} />
      ) : (
        <QueryStatus isPending={query.isPending} error={query.error} />
      )}
    </section>
  );
}
