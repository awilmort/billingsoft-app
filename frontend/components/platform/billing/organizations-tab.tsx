'use client';

import type { BillingOrganization } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useDeferredValue, useState, type FormEvent } from 'react';
import { FormError, FormField } from '@/components/auth/form-parts';
import {
  BILLING_QUERY_KEY,
  BillingTable,
  CheckboxField,
  EmptyRow,
  Pager,
  Th,
  useRefreshBilling,
} from '@/components/platform/billing/billing-ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { platformApi } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { ORGANIZATIONS_PATH } from '@/lib/platform-routes';
import { useMoment } from '@/lib/use-moment';
import { useSubmit } from '@/lib/use-submit';

const COLUMNS = 8;

/**
 * Each Organization as BillingSoft bills it: its plan, what it contracted, its discount, where its
 * charges go and what it owes, with the reason when the monthly run does not charge it. Where
 * charges go, and whether the run charges it, are edited here; its plan and discount, on its page.
 */
export function OrganizationsTab() {
  const t = useTranslations('platform.billing.organizations');
  const tPlans = useTranslations('plans.names');
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search.trim());
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<BillingOrganization | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const moment = useMoment();
  const organizations = useQuery({
    queryKey: [...BILLING_QUERY_KEY, 'organizations', { query, page }],
    queryFn: () => platformApi.billingOrganizations({ q: query || undefined, page }),
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="max-w-sm">
        <FormField
          label={t('search')}
          type="search"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
          }}
        />
      </div>
      {notice && (
        <p role="status" className="rounded-lg border border-success/40 bg-success/5 p-3 text-sm">
          {notice}
        </p>
      )}
      {organizations.isError && <FormError error={organizations.error} />}

      <BillingTable caption={t('columns.organization')}>
        <thead className="border-b text-muted-foreground">
          <tr>
            <Th>{t('columns.organization')}</Th>
            <Th>{t('columns.plan')}</Th>
            <Th align="right">{t('columns.contracted')}</Th>
            <Th>{t('columns.discount')}</Th>
            <Th>{t('columns.email')}</Th>
            <Th align="right">{t('columns.balance')}</Th>
            <Th>{t('columns.status')}</Th>
            <Th />
          </tr>
        </thead>
        <tbody className="divide-y">
          {organizations.isPending && (
            <EmptyRow columns={COLUMNS}>
              <Loader2 className="mx-auto size-5 animate-spin" aria-hidden />
            </EmptyRow>
          )}
          {organizations.data?.items.length === 0 && (
            <EmptyRow columns={COLUMNS}>{t('empty')}</EmptyRow>
          )}
          {organizations.data?.items.map((organization) => (
            <tr key={organization.id}>
              <td className="px-4 py-3">
                <Link
                  href={`${ORGANIZATIONS_PATH}/${organization.id}`}
                  className="font-medium text-primary-deep underline-offset-4 hover:underline"
                >
                  {organization.razonSocial}
                </Link>
                <span className="block text-xs text-muted-foreground">{organization.rnc}</span>
              </td>
              <td className="px-4 py-3">{tPlans(organization.plan)}</td>
              <td className="px-4 py-3 text-right tabular-nums">
                {organization.contractedPrice === undefined
                  ? '—'
                  : t('perMonth', { amount: formatPesos(organization.contractedPrice) })}
              </td>
              <td className="px-4 py-3 tabular-nums">
                {organization.discount
                  ? organization.discount.kind === 'percent'
                    ? `${organization.discount.value}%`
                    : formatPesos(organization.discount.value)
                  : '—'}
              </td>
              <td className="px-4 py-3">{organization.contactEmail ?? '—'}</td>
              <td className="px-4 py-3 text-right tabular-nums">
                {organization.balance > 0 ? (
                  <strong>{formatPesos(organization.balance)}</strong>
                ) : (
                  '—'
                )}
              </td>
              <td className="px-4 py-3">
                <span className="flex flex-wrap gap-1">
                  {organization.access ? (
                    <Badge
                      variant={
                        organization.access === 'active'
                          ? 'success'
                          : organization.access === 'locked'
                            ? 'destructive'
                            : organization.access === 'grace'
                              ? 'warning'
                              : 'neutral'
                      }
                    >
                      {t(`access.${organization.access}`)}
                    </Badge>
                  ) : organization.notCharged ? (
                    <Badge>{t(`notCharged.${organization.notCharged}`)}</Badge>
                  ) : organization.paused ? (
                    <Badge variant="warning">{t('paused')}</Badge>
                  ) : !organization.isActive ? (
                    <Badge>{t('inactive')}</Badge>
                  ) : (
                    <Badge variant="success">{t('active')}</Badge>
                  )}
                  {organization.manual && <Badge>{t('manualBadge')}</Badge>}
                  {organization.lock && (
                    <Badge variant="destructive">{t(`lock.${organization.lock.reason}`)}</Badge>
                  )}
                  {organization.cancellationRequestedAt && (
                    <Badge variant="warning">{t('cancellationRequested')}</Badge>
                  )}
                  {organization.customPlanRequest && (
                    <Badge variant="warning">
                      {t('customPlanRequested', {
                        count: organization.customPlanRequest.transactions,
                      })}
                    </Badge>
                  )}
                </span>
                {organization.paidThrough && (
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {t('paidThrough', { date: moment(organization.paidThrough) })}
                    {organization.packs > 0 && ` · ${t('packs', { count: organization.packs })}`}
                  </span>
                )}
              </td>
              <td className="px-4 py-3 text-right">
                <Button variant="outline" size="sm" onClick={() => setEditing(organization)}>
                  {t('edit')}
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </BillingTable>
      {organizations.data && (
        <Pager
          page={page}
          pageSize={organizations.data.pageSize}
          total={organizations.data.total}
          onPage={setPage}
        />
      )}

      <EditOrganizationDialog
        key={editing?.id ?? 'none'}
        organization={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          setNotice(t('saved'));
        }}
      />
    </div>
  );
}

function EditOrganizationDialog({
  organization,
  onClose,
  onSaved,
}: {
  organization: BillingOrganization | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations('platform.billing.organizations');
  const tCommon = useTranslations('platform.billing.common');
  const refresh = useRefreshBilling();
  const [email, setEmail] = useState(organization?.billingEmail ?? '');
  const [paused, setPaused] = useState(organization?.paused ?? false);
  const [manual, setManual] = useState(organization?.manual ?? false);
  const [days, setDays] = useState('15');
  const [reason, setReason] = useState('');
  const { submit, pending, error, fieldErrors } = useSubmit(async () => {
    await platformApi.updateBillingOrganization(organization!.id, {
      billingEmail: email.trim(),
      paused,
      manual,
    });
    await refresh();
    onSaved();
  });
  const grant = useSubmit(async () => {
    await platformApi.grantTerm(organization!.id, { days: Number(days), reason: reason.trim() });
    await refresh();
    onSaved();
  });

  return (
    <Dialog open={!!organization} onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        title={t('editTitle', { name: organization?.razonSocial ?? '' })}
        closeLabel={tCommon('close')}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void submit();
          }}
          noValidate
        >
          <FormField
            label={t('email')}
            type="email"
            hint={t('emailHelp')}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            error={fieldErrors.billingEmail}
          />
          <CheckboxField
            label={t('pause')}
            hint={t('pauseHelp')}
            checked={paused}
            onChange={setPaused}
          />
          <CheckboxField
            label={t('manual')}
            hint={t('manualHelp')}
            checked={manual}
            onChange={setManual}
          />
          <FormError error={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Loader2 className="animate-spin" aria-hidden />}
              {tCommon('save')}
            </Button>
          </div>
        </form>
        {organization?.access && (
          <div className="flex flex-col gap-3 border-t pt-4">
            <h3 className="font-semibold">{t('grantTitle')}</h3>
            <p className="text-sm text-muted-foreground">{t('grantHelp')}</p>
            <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
              <FormField
                label={t('grantDays')}
                type="number"
                inputMode="numeric"
                min="1"
                max="366"
                value={days}
                onChange={(event) => setDays(event.target.value)}
                error={grant.fieldErrors.days}
              />
              <FormField
                label={t('grantReason')}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                error={grant.fieldErrors.reason}
              />
            </div>
            <FormError error={grant.error} />
            <div>
              <Button
                type="button"
                variant="outline"
                onClick={() => void grant.submit()}
                disabled={grant.pending || reason.trim().length < 3}
              >
                {grant.pending && <Loader2 className="animate-spin" aria-hidden />}
                {t('grantAction')}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
