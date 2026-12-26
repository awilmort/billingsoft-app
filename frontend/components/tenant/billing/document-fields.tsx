'use client';

import {
  ADJUSTMENT_KINDS,
  ADJUSTMENT_MODES,
  AMOUNTS_IN,
  ECF_TYPE_RULES,
  INCOME_TYPES,
  LEGAL_TIP_RATE,
  OTHER_CURRENCIES,
  type AdjustmentKind,
  type AdjustmentMode,
  type AmountsIn,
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
import { ChargesFields, type AdjustmentValues } from '@/components/tenant/billing/document-charges';
import { Button } from '@/components/ui/button';
import { useTenantSession } from '@/components/tenant/tenant-session';
import { listErrorMessage } from '@/lib/use-api-form';

const PAYMENT_TYPES = ['cash', 'credit', 'free'] as const;

/** A line's discount or surcharge as the form holds it: how it is expressed, and a blank value for none. */
export interface LineAdjustmentValues {
  mode: AdjustmentMode;
  value: string;
}

const blankLineAdjustment = (): LineAdjustmentValues => ({ mode: 'percent', value: '' });

/** A line as the form holds it: what the user typed, blank where nothing is. */
export interface LineValues {
  name: string;
  kind: LineKind;
  quantity: string;
  unitPrice: string;
  tax: LineTax;
  /** The legal tip is charged on it. */
  legalTip: boolean;
  withholding: { itbis: string; isr: string };
  discount: LineAdjustmentValues;
  surcharge: LineAdjustmentValues;
}

/** The other currency as the form holds it: all blank for a document in pesos only. */
export interface CurrencyValues {
  code: string;
  rate: string;
  /** What the form's amounts are typed in. */
  amountsIn: AmountsIn | '';
}

export const blankCurrency = (): CurrencyValues => ({ code: '', rate: '', amountsIn: '' });

/**
 * The code of the currency the form's amounts are typed in, when the document has another one: a
 * document in pesos only need not say so.
 */
export const typedCurrency = ({ code, amountsIn }: CurrencyValues): string | undefined =>
  code ? (amountsIn === 'currency' ? code : 'DOP') : undefined;

/** What every document's form holds, whatever else it asks. */
export interface DocumentFieldValues {
  type: EcfType;
  incomeType?: IncomeType;
  payment: { type: (typeof PAYMENT_TYPES)[number]; dueOn?: string };
  currency: CurrencyValues;
  /** The unit prices include ITBIS. */
  pricesIncludeTax: boolean;
  adjustments: AdjustmentValues[];
  lines: LineValues[];
}

/**
 * An empty line, kinded as `type` first admits, taxed as the Organization's `defaultTax` where the
 * type admits it, and carrying the legal tip if the Organization's default says so.
 */
export function newLine(
  type: EcfType,
  { defaultTax, legalTip }: { defaultTax: LineTax; legalTip: boolean },
): LineValues {
  const { lineKinds, lineTaxes } = ECF_TYPE_RULES[type];
  return {
    name: '',
    kind: lineKinds.includes('service') ? 'service' : lineKinds[0]!,
    quantity: '1',
    unitPrice: '',
    tax: lineTaxes.includes(defaultTax) ? defaultTax : lineTaxes[0]!,
    legalTip,
    withholding: { itbis: '', isr: '' },
    discount: blankLineAdjustment(),
    surcharge: blankLineAdjustment(),
  };
}

/** A line of an issued document, as the form holds it: where a note on it starts. */
export const lineFrom = ({
  withholding,
  legalTip,
  discount,
  surcharge,
  ...line
}: IssuedLine): LineValues => ({
  ...line,
  legalTip: legalTip ?? false,
  withholding: { itbis: withholding?.itbis ?? '', isr: withholding?.isr ?? '' },
  discount: discount ?? blankLineAdjustment(),
  surcharge: surcharge ?? blankLineAdjustment(),
});

/** Whether a line of a type with `rules` states what it withholds of `tax`. */
const withholds = (rules: EcfTypeRules, tax: 'itbis' | 'isr') =>
  rules.withholding.lines !== 'forbidden' && rules.withholding[tax] !== 'forbidden';

/**
 * The discount or the surcharge of line `index`, where the type admits them: expressed as a
 * percentage of the line or as an amount (with ITBIS if the prices include it), blank for none.
 */
function LineAdjustmentFields({ index, kind }: { index: number; kind: AdjustmentKind }) {
  const t = useTranslations('tenant.documentForm');
  const tEcf = useTranslations('ecf');
  const {
    register,
    watch,
    formState: { errors },
  } = useFormContext<DocumentFieldValues>();
  const fieldErrors = errors.lines?.[index]?.[kind];
  const isAmount = watch(`lines.${index}.${kind}.mode`) === 'amount';
  const currency = typedCurrency(watch('currency'));
  const label = t(kind === 'discount' ? 'lineDiscountValue' : 'lineSurchargeValue');
  return (
    <div className="grid gap-4 sm:col-span-3 sm:grid-cols-[2fr_1fr]">
      <SelectField
        label={t(kind === 'discount' ? 'lineDiscount' : 'lineSurcharge')}
        {...register(`lines.${index}.${kind}.mode`)}
        options={ADJUSTMENT_MODES.map((value) => ({
          value,
          label: tEcf(`adjustmentModes.${value}`),
        }))}
        error={fieldErrors?.mode?.message}
      />
      <FormField
        label={isAmount && currency ? t('inCurrency', { label, currency }) : label}
        inputMode="decimal"
        {...register(`lines.${index}.${kind}.value`)}
        error={fieldErrors?.value?.message}
      />
    </div>
  );
}

/**
 * The fields of a document of any type, as its rules (shared/src/ecfTypes.ts) shape them: its
 * income type where it states one, its payment (on credit only where it may be sold so), and its
 * lines, with the taxes and kinds it admits and what each line withholds where it does. Renders
 * inside a react-hook-form whose values extend `DocumentFieldValues`, with `shouldUnregister`, so a
 * field its type does not have is never sent. `fixedCurrency`: the document's currency is given, as
 * a credit note's is, and is shown instead of asked.
 */
export function DocumentFields({ fixedCurrency = false }: { fixedCurrency?: boolean }) {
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
  const currency = watch('currency');
  const typedIn = typedCurrency(currency);
  /** The label of an amount, saying its currency when the document has more than pesos. */
  const amountLabel = (label: string) =>
    typedIn ? t('inCurrency', { label, currency: typedIn }) : label;
  const organization = useTenantSession().organization;
  const pricesIncludeTax = watch('pricesIncludeTax');

  // A type changed to one that admits less: keep every choice within what it admits.
  useEffect(() => {
    getValues('lines').forEach((line, index) => {
      if (!rules.lineTaxes.includes(line.tax)) setValue(`lines.${index}.tax`, rules.lineTaxes[0]!);
      if (!rules.lineKinds.includes(line.kind)) {
        setValue(`lines.${index}.kind`, rules.lineKinds[0]!);
      }
      if (!rules.adjustments) {
        for (const kind of ADJUSTMENT_KINDS)
          setValue(`lines.${index}.${kind}`, blankLineAdjustment());
      }
    });
    if (!rules.credit && getValues('payment.type') === 'credit') setValue('payment.type', 'cash');
    if (!rules.adjustments) setValue('adjustments', []);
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
        {fixedCurrency ? (
          <>
            {/* Still values of the form, which drops unregistered ones. */}
            <input type="hidden" {...register('currency.code')} />
            <input type="hidden" {...register('currency.rate')} />
            <input type="hidden" {...register('currency.amountsIn')} />
            {typedIn && (
              <p className="text-sm text-muted-foreground sm:col-span-2">
                {t('fixedCurrency', { code: currency.code, rate: currency.rate, typedIn })}
              </p>
            )}
          </>
        ) : (
          <>
            <SelectField
              label={t('currency')}
              {...register('currency.code', {
                // Prices are typed in the chosen currency unless the user says otherwise; back to
                // pesos, neither that nor the rate applies.
                onChange: (event) => {
                  if (!event.target.value) setValue('currency', blankCurrency());
                  else if (!getValues('currency.amountsIn')) {
                    setValue('currency.amountsIn', 'currency');
                  }
                },
              })}
              options={[
                { value: '', label: t('pesosOnly') },
                ...OTHER_CURRENCIES.map((value) => ({
                  value,
                  label: tEcf(`currencies.${value}`),
                })),
              ]}
              error={errors.currency?.code?.message}
            />
            {/* Always registered, so that clearing the currency clears what is sent. */}
            <div className={currency.code ? undefined : 'hidden'}>
              <FormField
                label={t('exchangeRate')}
                hint={t('exchangeRateHint')}
                inputMode="decimal"
                {...register('currency.rate')}
                error={errors.currency?.rate?.message}
              />
            </div>
            <div className={currency.code ? undefined : 'hidden'}>
              <SelectField
                label={t('amountsIn')}
                {...register('currency.amountsIn')}
                options={[
                  ...(currency.code ? [] : [{ value: '', label: '' }]),
                  ...AMOUNTS_IN.toReversed().map((value) => ({
                    value,
                    label: value === 'DOP' ? 'DOP' : currency.code,
                  })),
                ]}
                error={errors.currency?.amountsIn?.message}
              />
            </div>
          </>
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
                  label={amountLabel(pricesIncludeTax ? t('unitPriceWithTax') : t('unitPrice'))}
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
              {rules.adjustments &&
                ADJUSTMENT_KINDS.map((kind) => (
                  <LineAdjustmentFields key={kind} index={index} kind={kind} />
                ))}
              {rules.additionalTaxes && (
                <label className="flex items-center gap-2 text-sm sm:col-span-6">
                  <input
                    type="checkbox"
                    className="size-4"
                    {...register(`lines.${index}.legalTip`)}
                  />
                  {t('legalTipLine', { rate: LEGAL_TIP_RATE })}
                </label>
              )}
              {lineErrors?.legalTip?.message && (
                <p className="text-sm text-destructive sm:col-span-6">
                  {lineErrors.legalTip.message}
                </p>
              )}
              {withholds(rules, 'itbis') && (
                <div className="sm:col-span-3">
                  <FormField
                    label={amountLabel(t('itbisWithheld'))}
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
                    label={amountLabel(t('isrWithheld'))}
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
          onClick={() => append(newLine(type, organization))}
        >
          <Plus aria-hidden />
          {t('addLine')}
        </Button>
        {listErrorMessage(errors.lines) && (
          <p className="text-sm text-destructive">{listErrorMessage(errors.lines)}</p>
        )}
      </section>

      <ChargesFields rules={rules} />
    </>
  );
}
