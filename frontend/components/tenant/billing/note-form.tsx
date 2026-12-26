'use client';

import {
  ECF_TYPE_RULES,
  formatAmount,
  isModifiable,
  issueNoteRequestSchema,
  NOTE_MODIFICATIONS,
  type DocumentDetail,
  type IssueNote,
  type NoteModification,
  type NoteType,
} from '@billingsoft/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { FormProvider } from 'react-hook-form';
import { FormError, FormField, SelectField } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/shell/page-header';
import {
  blankCurrency,
  DocumentFields,
  lineFrom,
  newLine,
  type CurrencyValues,
  type DocumentFieldValues,
} from '@/components/tenant/billing/document-fields';
import { adjustmentFrom } from '@/components/tenant/billing/document-charges';
import { DocumentPreviewCard } from '@/components/tenant/billing/document-preview';
import { DOCUMENTS_QUERY_KEY } from '@/components/tenant/billing/documents';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { usePermission, useTenantSession } from '@/components/tenant/tenant-session';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { DOCUMENTS_PATH } from '@/lib/tenant-routes';
import { useApiForm } from '@/lib/use-api-form';

interface NoteValues extends DocumentFieldValues {
  type: NoteType;
  modification: NoteModification;
  reason: string;
}

/**
 * Issues a credit (34) or debit (33) note on one of the Organization's documents, to its buyer:
 * loads the document, then the form.
 */
export function NoteForm({ documentId, type }: { documentId: string; type: NoteType }) {
  const t = useTranslations('tenant.noteForm');
  const document = useQuery({
    queryKey: [...DOCUMENTS_QUERY_KEY, documentId],
    queryFn: () => api.document(documentId),
  });

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <Link
        href={`${DOCUMENTS_PATH}/${documentId}`}
        className="flex items-center gap-1 text-sm text-primary-deep underline-offset-4 hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden />
        {t('backToDocument')}
      </Link>
      {document.data ? (
        <NoteOn original={document.data.document} type={type} />
      ) : (
        <QueryStatus isPending={document.isPending} error={document.error} />
      )}
    </div>
  );
}

/**
 * The other currency a note on `original` starts with: the document's, at its rate. A credit note's
 * amounts are the document's, in that currency only when they can be said in it exactly.
 */
function noteCurrency(
  { otherCurrency, pricedInOtherCurrency }: DocumentDetail,
  creditNote: boolean,
): CurrencyValues {
  if (!otherCurrency) return blankCurrency();
  const { code, rate } = otherCurrency;
  return { code, rate, amountsIn: creditNote && !pricedInOtherCurrency ? 'DOP' : 'currency' };
}

/**
 * The note's form. A credit note starts from the document's lines, to keep or reduce; a debit
 * note, from an empty one. A credit note credits at most what is left of the document.
 */
function NoteOn({ original, type }: { original: DocumentDetail; type: NoteType }) {
  const t = useTranslations('tenant.noteForm');
  const tTypes = useTranslations('ecf.types');
  const router = useRouter();
  const queryClient = useQueryClient();
  const mayVoid = usePermission('billing.invoices.void');
  const organization = useTenantSession().organization;
  const { creditNote } = ECF_TYPE_RULES[type];
  // In the currency it was sold in, when that says its amounts exactly; in pesos otherwise.
  const start = original.pricedInOtherCurrency ?? original;
  const { form, error, submitWith, pending } = useApiForm<NoteValues, IssueNote>(
    issueNoteRequestSchema,
    {
      defaultValues: {
        type,
        modification: 'correctsAmounts',
        reason: '',
        incomeType: original.incomeType ?? '01',
        payment: { type: 'cash', dueOn: '' },
        currency: noteCurrency(original, creditNote),
        pricesIncludeTax: creditNote
          ? (original.pricesIncludeTax ?? false)
          : organization.pricesIncludeTax,
        // A credit note starts as the document was, discounts and surcharges included.
        adjustments: creditNote ? start.adjustments.map(adjustmentFrom) : [],
        lines: creditNote ? start.lines.map(lineFrom) : [newLine(type, organization)],
      },
      shouldUnregister: true,
    },
  );

  const onSubmit = submitWith(async (values) => {
    const { document } = await api.issueNote(original.id, values);
    await queryClient.invalidateQueries({ queryKey: DOCUMENTS_QUERY_KEY });
    router.push(`${DOCUMENTS_PATH}/${document.id}`);
  });

  const header = (
    <PageHeader
      title={t('title', { type: tTypes(type), encf: original.encf })}
      description={t('description')}
    />
  );
  if (!isModifiable(original.status)) {
    return (
      <>
        {header}
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">{t('unmodifiable')}</p>
      </>
    );
  }
  // A decimal string with no digit above zero: nothing left to credit.
  if (creditNote && !/[1-9]/.test(original.creditable)) {
    return (
      <>
        {header}
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">{t('fullyCredited')}</p>
      </>
    );
  }

  return (
    <>
      {header}
      <dl className="grid gap-4 rounded-xl border bg-card p-6 sm:grid-cols-3">
        <div>
          <dt className="text-sm text-muted-foreground">{t('buyer')}</dt>
          <dd>{original.buyerName ?? t('noBuyer')}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">{t('originalTotal')}</dt>
          <dd className="tabular-nums">DOP {formatAmount(original.total)}</dd>
        </div>
        {creditNote && (
          <div>
            <dt className="text-sm text-muted-foreground">{t('creditable')}</dt>
            <dd className="font-semibold tabular-nums">DOP {formatAmount(original.creditable)}</dd>
          </div>
        )}
      </dl>
      <FormProvider {...form}>
        <form onSubmit={onSubmit} className="flex flex-col gap-6" noValidate>
          {/* The page fixes the type; it is still a value of the form, which drops unregistered ones. */}
          <input type="hidden" {...form.register('type')} />
          <section className="grid gap-4 rounded-xl border bg-card p-6 sm:grid-cols-2">
            <SelectField
              label={t('modification')}
              {...form.register('modification')}
              options={NOTE_MODIFICATIONS.filter((value) => value !== 'void' || mayVoid).map(
                (value) => ({ value, label: t(`modifications.${value}`) }),
              )}
              error={form.formState.errors.modification?.message}
            />
            <FormField
              label={t('reason')}
              hint={t('reasonHint')}
              maxLength={90}
              {...form.register('reason')}
              error={form.formState.errors.reason?.message}
            />
          </section>

          <DocumentFields fixedCurrency={creditNote} />
          <DocumentPreviewCard
            schema={issueNoteRequestSchema}
            send={(request) => api.previewNote(original.id, request)}
          />

          <Button type="submit" size="lg" className="h-11 self-start" disabled={pending}>
            {pending && <Loader2 className="animate-spin" aria-hidden />}
            {pending ? t('issuing') : t('issue')}
          </Button>
          <FormError error={error} />
        </form>
      </FormProvider>
    </>
  );
}
