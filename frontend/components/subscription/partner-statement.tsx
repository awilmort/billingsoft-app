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
import { DOMINICAN_TIME_ZONE } from '@/lib/use-moment';

type Line = PartnerStatement['platform'];

/** A plan's charge as the statement lists it: the amount, and per what it is charged. */
function ChargeCell({ line }: { line: Line }) {
  const t = useTranslations('partnerStatement');
  if (!line.charge) return <span className="text-muted-foreground">{t('quoted')}</span>;
  return (
    <>
      {formatPesos(line.charge.total)}
      <span className="text-muted-foreground">
        {' '}
        {line.billingInterval === 'annual' ? t('perYear') : t('perMonth')}
      </span>
    </>
  );
}

function Row({ name, detail, line }: { name: string; detail?: string; line: Line }) {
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
 * What a partner owes BillingSoft this month: its platform fee and each active customer's plan at
 * the partner's price, with the extra transactions so far. The same for the partner, who is billed
 * it, and for the operator who bills it. Nothing invoices it yet.
 */
export function PartnerStatementView({ statement }: { statement: PartnerStatement }) {
  const t = useTranslations('partnerStatement');
  const format = useFormatter();
  const month = format.dateTime(new Date(statement.period.start), {
    month: 'long',
    year: 'numeric',
    timeZone: DOMINICAN_TIME_ZONE,
  });

  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex flex-col gap-1">
        <p className="text-muted-foreground">{t('lead', { month })}</p>
        <p className="flex items-baseline gap-2">
          <span className="text-3xl font-semibold tracking-tight tabular-nums">
            {formatPesos(statement.totals.monthly)}
          </span>
          <span className="text-muted-foreground">{t('perMonth')}</span>
        </p>
        {statement.totals.annual > 0 && (
          <p className="text-muted-foreground">
            {t('annualTotal', { amount: formatPesos(statement.totals.annual) })}
          </p>
        )}
      </div>

      {/* Keyboard users can scroll it when the table is wider than the page. */}
      <div
        className="overflow-x-auto rounded-xl border"
        role="region"
        aria-label={t('caption', { month })}
        tabIndex={0}
      >
        <table className="w-full min-w-xl text-left">
          <caption className="sr-only">{t('caption', { month })}</caption>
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
