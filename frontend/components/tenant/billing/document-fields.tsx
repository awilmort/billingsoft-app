'use client';

import {
  ECF_TYPE_RULES,
  INCOME_TYPES,
  type EcfType,
  type EcfTypeRules,
  type IncomeType,
  type IssuedLine,
  type LineKind,
  type LineTax,
  type Presence,
} from '@billingsoft/shared';
import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect } from 'react';
import { useFieldArray, useFormContext } from 'react-hook-form';
import { FormField, SelectField } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { useTenantSession } from '@/components/tenant/tenant-session';
import { listErrorMessage } from '@/lib/use-api-form';

const PAYMENT_TYPES = ['cash', 'credit', 'free'] as const;

/** A line as the form holds it: what the user typed, blank where nothing is. */
export interface LineValues {
  name: string;
  kind: LineKind;
  quantity: string;
  unitPrice: string;
  tax: LineTax;
  withholding: { itbis: string; isr: string };
}

/** What every document's form holds, whatever else it asks. */
export interface DocumentFieldValues {
  type: EcfType;
  incomeType?: IncomeType;
  payment: { type: (typeof PAYMENT_TYPES)[number]; dueOn?: string };
  lines: LineValues[];
}

/** An empty line, kinded as `type` first admits and taxed as `defaultTax`, where it admits it. */
export function newLine(type: EcfType, defaultTax: LineTax): LineValues {
  const { lineKinds, lineTaxes } = ECF_TYPE_RULES[type];
  return {
    name: '',
    kind: lineKinds.includes('service') ? 'service' : lineKinds[0]!,
    quantity: '1',
    unitPrice: '',
    tax: lineTaxes.includes(defaultTax) ? defaultTax : lineTaxes[0]!,
    withholding: { itbis: '', isr: '' },
  };
}

/** A line of an issued document, as the form holds it: where a note on it starts. */
export const lineFrom = ({ withholding, ...line }: IssuedLine): LineValues => ({
  ...line,
  withholding: { itbis: withholding?.itbis ?? '', isr: withholding?.isr ?? '' },
});

/** Whether a line of a type with `rules` states what it withholds of `tax`. */
const withholds = (rules: EcfTypeRules, tax: 'itbis' | 'isr') =>
  rules.withholding.lines !== 'forbidden' && rules.withholding[tax] !== 'forbidden';

/**
 * The fields of a document of any type, as its rules (shared/src/ecfTypes.ts) shape them: its
 * income type where it states one, its payment (on credit only where it may be sold so), and its
 * lines, with the taxes and kinds it admits and what each line withholds where it does. Renders
 * inside a react-hook-form whose values extend `DocumentFieldValues`, with `shouldUnregister`, so a
 * field its type does not have is never sent.
 */
export function DocumentFields() {
  const t = useTranslations('tenant.documentForm');
  const tEcf = useTranslations('ecf');
  const {
    register,
    control,
    watch,
    getValues,
    setValue,
    formState: { errors },
  } = useFormContext<DocumentFieldValues>();
  const { fields, append, remove } = useFieldArray({ control, name: 'lines' });
  const type = watch('type');
  const rules = ECF_TYPE_RULES[type];
  const paymentType = watch('payment.type');
  const { defaultTax } = useTenantSession().organization;

  // A type changed to one that admits less: keep every choice within what it admits.
  useEffect(() => {
    getValues('lines').forEach((line, index) => {
      if (!rules.lineTaxes.includes(line.tax)) setValue(`lines.${index}.tax`, rules.lineTaxes[0]!);
      if (!rules.lineKinds.includes(line.kind)) {
        setValue(`lines.${index}.kind`, rules.lineKinds[0]!);
      }
    });
    if (!rules.credit && getValues('payment.type') === 'credit') setValue('payment.type', 'cash');
  }, [rules, getValues, setValue]);

  /** The hint of a withheld amount: optional, or nothing when required. */
  const optional = (presence: Presence) => (presence === 'optional' ? t('optional') : undefined);

  return (
    <>
      <section className="grid gap-4 rounded-xl border bg-card p-6 sm:grid-cols-2">
        {rules.incomeType === 'required' && (
          <SelectField
            label={t('incomeType')}
            {...register('incomeType')}
            options={INCOME_TYPES.map((value) => ({
              value,
              label: tEcf(`incomeTypes.${value}`),
            }))}
            error={errors.incomeType?.message}
          />
        )}
        <SelectField
          label={t('payment')}
          {...register('payment.type')}
          options={PAYMENT_TYPES.filter((value) => value !== 'credit' || rules.credit).map(
            (value) => ({ value, label: tEcf(`payments.${value}`) }),
          )}
          error={errors.payment?.type?.message}
        />
        {paymentType === 'credit' && (
          <FormField
            label={t('dueOn')}
            type="date"
            {...register('payment.dueOn')}
            error={errors.payment?.dueOn?.message}
            required
          />
        )}
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="font-semibold">{t('lines')}</h2>
        {fields.map((field, index) => {
          const lineErrors = errors.lines?.[index];
          return (
            <fieldset
              key={field.id}
              className="grid gap-4 rounded-xl border bg-card p-6 sm:grid-cols-6"
            >
              <legend className="sr-only">{t('line', { number: index + 1 })}</legend>
              <div className="sm:col-span-6">
                <FormField
                  label={t('name')}
                  {...register(`lines.${index}.name`)}
                  error={lineErrors?.name?.message}
                  required
                />
              </div>
              <div className="sm:col-span-2">
                <SelectField
                  label={t('kind')}
                  {...register(`lines.${index}.kind`)}
                  options={rules.lineKinds.map((value) => ({
                    value,
                    label: tEcf(`kinds.${value}`),
                  }))}
                  error={lineErrors?.kind?.message}
                />
              </div>
              <FormField
                label={t('quantity')}
                inputMode="decimal"
                {...register(`lines.${index}.quantity`)}
                error={lineErrors?.quantity?.message}
                required
              />
              <div className="sm:col-span-2">
                <FormField
                  label={t('unitPrice')}
                  inputMode="decimal"
                  {...register(`lines.${index}.unitPrice`)}
                  error={lineErrors?.unitPrice?.message}
                  required
                />
              </div>
              <SelectField
                label={t('tax')}
                {...register(`lines.${index}.tax`)}
                options={rules.lineTaxes.map((value) => ({ value, label: tEcf(`taxes.${value}`) }))}
                error={lineErrors?.tax?.message}
              />
              {withholds(rules, 'itbis') && (
                <div className="sm:col-span-3">
                  <FormField
                    label={t('itbisWithheld')}
                    inputMode="decimal"
                    hint={optional(rules.withholding.itbis)}
                    {...register(`lines.${index}.withholding.itbis`)}
                    error={lineErrors?.withholding?.itbis?.message}
                  />
                </div>
              )}
              {withholds(rules, 'isr') && (
                <div className="sm:col-span-3">
                  <FormField
                    label={t('isrWithheld')}
                    inputMode="decimal"
                    hint={optional(rules.withholding.isr)}
                    {...register(`lines.${index}.withholding.isr`)}
                    error={lineErrors?.withholding?.isr?.message}
                  />
                </div>
              )}
              {lineErrors?.withholding?.message && (
                <p className="text-sm text-destructive sm:col-span-6">
                  {lineErrors.withholding.message}
                </p>
              )}
              {fields.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-11 self-end justify-self-start sm:col-span-6"
                  onClick={() => remove(index)}
                >
                  <Trash2 aria-hidden />
                  {t('removeLine', { number: index + 1 })}
                </Button>
              )}
            </fieldset>
          );
        })}
        <Button
          type="button"
          variant="outline"
          className="h-11 self-start"
          onClick={() => append(newLine(type, defaultTax))}
        >
          <Plus aria-hidden />
          {t('addLine')}
        </Button>
        {listErrorMessage(errors.lines) && (
          <p className="text-sm text-destructive">{listErrorMessage(errors.lines)}</p>
        )}
      </section>
    </>
  );
}
