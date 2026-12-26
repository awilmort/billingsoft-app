'use client';

import {
  ADJUSTMENT_DESCRIPTION_MAX,
  ADJUSTMENT_KINDS,
  ADJUSTMENT_MODES,
  LEGAL_TIP_RATE,
  LINE_TAXES,
  MAX_ADJUSTMENTS,
  type Adjustment,
  type EcfTypeRules,
  type IssuedAdjustment,
} from '@billingsoft/shared';
import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { get, useFieldArray, useFormContext, type FieldError } from 'react-hook-form';
import { FormField, SelectField } from '@/components/auth/form-parts';
import {
  typedCurrency,
  type DocumentFieldValues,
} from '@/components/tenant/billing/document-fields';
import { useTenantSession } from '@/components/tenant/tenant-session';
import { Button } from '@/components/ui/button';

/** A discount or surcharge as the form holds it: what the user typed. */
export type AdjustmentValues = Adjustment;

/** A discount or surcharge of an issued document, as the form holds it: where a note starts. */
export const adjustmentFrom = ({
  kind,
  description,
  tax,
  mode,
  value,
}: IssuedAdjustment): AdjustmentValues => ({ kind, description, tax, mode, value });

/**
 * One discount or surcharge of the list `list` of the enclosing form (the document's, or the
 * Organization's saved fees): what it is, what it is called, which tax category it affects, and
 * its value as a percentage or an amount (of `currency`, when the document has more than pesos).
 */
export function AdjustmentRow({
  list,
  index,
  currency,
  onRemove,
}: {
  list: string;
  index: number;
  currency?: string;
  onRemove: () => void;
}) {
  const t = useTranslations('tenant.documentForm');
  const tEcf = useTranslations('ecf');
  const {
    register,
    watch,
    formState: { errors },
  } = useFormContext();
  const isAmount = watch(`${list}.${index}.mode`) === 'amount';
  const message = (field: string) =>
    (get(errors, `${list}.${index}.${field}`) as FieldError | undefined)?.message;
  return (
    <fieldset className="grid gap-4 rounded-lg border p-4 sm:grid-cols-4">
      <legend className="px-1 text-sm font-medium">{t('adjustment', { number: index + 1 })}</legend>
      <SelectField
        label={t('adjustmentKind')}
        {...register(`${list}.${index}.kind`)}
        options={ADJUSTMENT_KINDS.map((value) => ({
          value,
          label: tEcf(`adjustmentKinds.${value}`),
        }))}
        error={message('kind')}
      />
      <div className="sm:col-span-3">
        <FormField
          label={t('adjustmentDescription')}
          maxLength={ADJUSTMENT_DESCRIPTION_MAX}
          {...register(`${list}.${index}.description`)}
          error={message('description')}
          required
        />
      </div>
      <SelectField
        label={t('adjustmentTax')}
        {...register(`${list}.${index}.tax`)}
        options={LINE_TAXES.map((value) => ({ value, label: tEcf(`taxes.${value}`) }))}
        error={message('tax')}
      />
      <SelectField
        label={t('adjustmentMode')}
        {...register(`${list}.${index}.mode`)}
        options={ADJUSTMENT_MODES.map((value) => ({
          value,
          label: tEcf(`adjustmentModes.${value}`),
        }))}
        error={message('mode')}
      />
      <FormField
        label={
          isAmount && currency
            ? t('inCurrency', { label: t('adjustmentValue'), currency })
            : t('adjustmentValue')
        }
        inputMode="decimal"
        {...register(`${list}.${index}.value`)}
        error={message('value')}
        required
      />
      <Button
        type="button"
        variant="ghost"
        className="h-11 self-end justify-self-start"
        onClick={onRemove}
      >
        <Trash2 aria-hidden />
        {t('removeAdjustment', { number: index + 1 })}
      </Button>
    </fieldset>
  );
}

/** What a new discount or surcharge starts as, in any list of them: a discount of a percentage. */
export const BLANK_ADJUSTMENT: AdjustmentValues = {
  kind: 'discount',
  description: '',
  tax: 'itbis18',
  mode: 'percent',
  value: '',
};

/**
 * What a document states beyond its lines' prices (docs/DOCUMENT_CHARGES_PLAN.md), where its type's
 * rules admit it: whether the prices include ITBIS, the legal tip (all the lines at once, each
 * line has its own switch too) and the global discounts and surcharges, from the Organization's
 * saved fees or typed. Renders inside the document form.
 */
export function ChargesFields({ rules }: { rules: EcfTypeRules }) {
  const t = useTranslations('tenant.documentForm');
  const tEcf = useTranslations('ecf');
  const { fees } = useTenantSession().organization;
  const { register, control, watch, setValue } = useFormContext<DocumentFieldValues>();
  const { fields, append, remove } = useFieldArray({ control, name: 'adjustments' });
  const lines = watch('lines');
  const currency = typedCurrency(watch('currency'));
  // A saved fee's fixed amount is in pesos: it is not one of a document typed in another currency.
  const usableFees = fees.filter(
    (fee) => fee.mode === 'percent' || currency === undefined || currency === 'DOP',
  );
  const allTipped = lines.length > 0 && lines.every((line) => line.legalTip);

  if (!rules.pricesIndicator && !rules.additionalTaxes && !rules.adjustments) return null;
  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card p-6">
      <h2 className="font-semibold">{t('charges')}</h2>
      {rules.pricesIndicator && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 size-4" {...register('pricesIncludeTax')} />
          <span>
            {t('pricesIncludeTax')}
            <span className="block text-muted-foreground">{t('pricesIncludeTaxHint')}</span>
          </span>
        </label>
      )}
      {rules.additionalTaxes && (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 size-4"
            checked={allTipped}
            onChange={(event) =>
              lines.forEach((_, index) => setValue(`lines.${index}.legalTip`, event.target.checked))
            }
          />
          <span>
            {t('legalTipAll', { rate: LEGAL_TIP_RATE })}
            <span className="block text-muted-foreground">{t('legalTipHint')}</span>
          </span>
        </label>
      )}
      {rules.adjustments && (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">{t('adjustmentsHint')}</p>
          {fields.map((field, index) => (
            <AdjustmentRow
              key={field.id}
              list="adjustments"
              index={index}
              currency={currency}
              onRemove={() => remove(index)}
            />
          ))}
          {fields.length < MAX_ADJUSTMENTS && (
            <div className="flex flex-wrap items-end gap-4">
              <Button
                type="button"
                variant="outline"
                className="h-11"
                onClick={() => append(BLANK_ADJUSTMENT)}
              >
                <Plus aria-hidden />
                {t('addAdjustment')}
              </Button>
              {usableFees.length > 0 && (
                <SelectField
                  label={t('addSavedFee')}
                  value=""
                  onChange={(event) => {
                    const fee = usableFees[Number(event.target.value)];
                    if (fee) append(fee);
                  }}
                  options={[
                    { value: '', label: t('chooseSavedFee') },
                    ...usableFees.map((fee, index) => ({
                      value: String(index),
                      label: `${tEcf(`adjustmentKinds.${fee.kind}`)}: ${fee.description}`,
                    })),
                  ]}
                />
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
