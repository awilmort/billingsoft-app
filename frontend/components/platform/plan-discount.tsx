'use client';

import {
  DISCOUNT_KINDS,
  type PlanDiscount,
  type PlatformOrganization,
  type UpdateOrganizationRequest,
} from '@billingsoft/shared';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError, FormField, SelectField } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { formatPesos } from '@/lib/money';
import { useSubmit } from '@/lib/use-submit';

type DiscountKind = PlanDiscount['kind'];

/**
 * The discount an operator grants on the Organization's plan, in percent or pesos, until removed.
 * Offered only where BillingSoft charges a published price: not on a custom plan (negotiated) nor
 * to a partner's customer (the partner charges them), which the API refuses as well.
 */
export function PlanDiscountSection({
  organization,
  onChange,
}: {
  organization: PlatformOrganization;
  onChange: (changes: UpdateOrganizationRequest) => Promise<void>;
}) {
  const t = useTranslations('platform.form');
  const tPlans = useTranslations('plans.names');
  const [kind, setKind] = useState<DiscountKind>(organization.discount?.kind ?? 'percent');
  const [value, setValue] = useState(String(organization.discount?.value ?? ''));
  const [confirming, setConfirming] = useState(false);
  const save = useSubmit(async () => {
    // Whatever the answer, the form below says it (what was refused, on which field).
    try {
      await onChange({ discount: { kind, value: amount } });
    } finally {
      setConfirming(false);
    }
  });
  const remove = useSubmit(onChange);

  const amount = Number(value);
  const valid = value.trim() !== '' && Number.isFinite(amount);
  const notApplicable = organization.partnerId
    ? t('discountPartner')
    : organization.plan === 'custom'
      ? t('discountCustom')
      : undefined;

  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-6">
      <h2 className="font-semibold">{t('discountTitle')}</h2>
      {notApplicable ? (
        <p className="text-sm text-muted-foreground">{notApplicable}</p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{t('discountHint')}</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              label={t('discountKind')}
              value={kind}
              onChange={(event) => setKind(event.target.value as DiscountKind)}
              options={DISCOUNT_KINDS.map((option) => ({
                value: option,
                label: t(`discountKinds.${option}`),
              }))}
            />
            <FormField
              label={t('discountValue')}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              inputMode="decimal"
              error={save.fieldErrors.discount}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              className="h-11"
              onClick={() => setConfirming(true)}
              disabled={!valid || save.pending}
            >
              {t('saveDiscount')}
            </Button>
            {organization.discount && (
              <Button
                variant="outline"
                className="h-11"
                onClick={() => void remove.submit({ discount: null })}
                disabled={remove.pending}
              >
                {t('removeDiscount')}
              </Button>
            )}
          </div>
          <FormError error={save.error ?? remove.error} />
        </>
      )}
      <Dialog
        open={confirming}
        onOpenChange={(open) => !open && !save.pending && setConfirming(false)}
      >
        <DialogContent title={t('confirmDiscountTitle')} closeLabel={t('confirmDiscountClose')}>
          <p className="text-sm">
            {t('confirmDiscountBody', {
              name: organization.razonSocial,
              plan: tPlans(organization.plan),
              discount: kind === 'percent' ? `${amount} %` : formatPesos(amount),
            })}
          </p>
          <p className="text-sm text-muted-foreground">
            {t(
              kind === 'percent' && amount >= 100
                ? 'confirmDiscountFree'
                : 'confirmDiscountMaybeFree',
            )}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirming(false)} disabled={save.pending}>
              {t('confirmDiscountCancel')}
            </Button>
            <Button onClick={() => void save.submit()} disabled={save.pending}>
              {save.pending && <Loader2 className="animate-spin" aria-hidden />}
              {t('confirmDiscountAction')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
