'use client';

import {
  ECF_TYPE_RULES,
  formatAmount,
  INVOICE_TYPES,
  issueInvoiceRequestSchema,
  type EcfTypeRules,
  type InvoiceType,
  type IssueInvoice,
} from '@billingsoft/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Controller, FormProvider } from 'react-hook-form';
import { FormError, SelectField } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/shell/page-header';
import { CustomerPicker } from '@/components/tenant/billing/customer-picker';
import {
  blankCurrency,
  DocumentFields,
  newLine,
  type DocumentFieldValues,
} from '@/components/tenant/billing/document-fields';
import { DocumentPreviewCard } from '@/components/tenant/billing/document-preview';
import { DOCUMENTS_QUERY_KEY } from '@/components/tenant/billing/documents';
import { useTenantSession } from '@/components/tenant/tenant-session';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { DOCUMENTS_PATH } from '@/lib/tenant-routes';
import { useApiForm } from '@/lib/use-api-form';

interface InvoiceValues extends DocumentFieldValues {
  type: InvoiceType;
  customerId: string;
}

/**
 * Issues a document of any type but a note: the API dates it today, numbers it from the
 * Organization's ranges, signs it and sends it to DGII, then this opens it. What the form asks
 * follows the type's rules: a customer where it names one (none on a minor expense), income type,
 * credit, taxes and withholding where it has them.
 */
export function InvoiceForm() {
  const t = useTranslations('tenant.invoiceForm');
  const tTypes = useTranslations('ecf.types');
  const router = useRouter();
  const queryClient = useQueryClient();
  const organization = useTenantSession().organization;
  const { form, error, submitWith, pending } = useApiForm<InvoiceValues, IssueInvoice>(
    issueInvoiceRequestSchema,
    {
      defaultValues: {
        type: '31',
        customerId: '',
        incomeType: '01',
        payment: { type: 'cash', dueOn: '' },
        currency: blankCurrency(),
        pricesIncludeTax: organization.pricesIncludeTax,
        adjustments: [],
        lines: [newLine('31', organization)],
      },
      shouldUnregister: true,
    },
  );
  const rules = ECF_TYPE_RULES[form.watch('type')];

  const onSubmit = submitWith(async (values) => {
    const { document } = await api.issueInvoice(values);
    await queryClient.invalidateQueries({ queryKey: DOCUMENTS_QUERY_KEY });
    router.push(`${DOCUMENTS_PATH}/${document.id}`);
  });

  /** What the customer of this type must be, when it is not just anyone. */
  function customerHint({ buyer }: EcfTypeRules): string | undefined {
    const ids = t(`identifications.${buyer.ids.length > 1 ? 'either' : buyer.ids[0]!}`);
    if (buyer.presence === 'optional') {
      if (buyer.identifiedFrom === undefined) return t('customerHints.optional', { ids });
      const amount = formatAmount(String(buyer.identifiedFrom));
      return t('customerHints.optionalFrom', { amount, ids });
    }
    if (buyer.idRequired) return t('customerHints.required', { ids });
    if (buyer.identifiedFrom !== undefined) {
      return t('customerHints.from', { amount: formatAmount(String(buyer.identifiedFrom)), ids });
    }
    return undefined;
  }

  /** The choice of no customer: a final consumer where the type allows one to stay anonymous. */
  function noCustomerLabel({ buyer }: EcfTypeRules): string {
    if (buyer.presence !== 'optional') return t('chooseCustomer');
    return buyer.identifiedFrom === undefined ? t('noCustomer') : t('finalConsumer');
  }

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader title={t('title')} description={t('description')} />
      <FormProvider {...form}>
        <form onSubmit={onSubmit} className="flex flex-col gap-6" noValidate>
          <section className="grid gap-4 rounded-xl border bg-card p-6">
            <SelectField
              label={t('type')}
              {...form.register('type')}
              options={INVOICE_TYPES.map((value) => ({ value, label: tTypes(value) }))}
              error={form.formState.errors.type?.message}
            />
            {rules.buyer.presence !== 'forbidden' && (
              <Controller
                control={form.control}
                name="customerId"
                render={({ field, fieldState }) => (
                  <CustomerPicker
                    label={t('customer')}
                    noneLabel={noCustomerLabel(rules)}
                    status="active"
                    value={field.value}
                    onChange={field.onChange}
                    error={fieldState.error?.message}
                    hint={customerHint(rules)}
                  />
                )}
              />
            )}
          </section>

          <DocumentFields />
          <DocumentPreviewCard schema={issueInvoiceRequestSchema} send={api.previewInvoice} />

          <Button type="submit" size="lg" className="h-11 self-start" disabled={pending}>
            {pending && <Loader2 className="animate-spin" aria-hidden />}
            {pending ? t('issuing') : t('issue')}
          </Button>
          <FormError error={error} />
        </form>
      </FormProvider>
    </div>
  );
}
