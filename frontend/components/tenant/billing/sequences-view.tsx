'use client';

import { ECF_TYPES, recordSequenceRequestSchema, type EcfType } from '@billingsoft/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField, FormStatus, SelectField } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/shell/page-header';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useSchemaSubmit } from '@/lib/use-schema-submit';

export const SEQUENCES_QUERY_KEY = ['sequences'] as const;

/** The e-NCF ranges DGII authorized the Organization, and recording a new one. */
export function SequencesView() {
  const t = useTranslations('tenant.sequences');
  const tTypes = useTranslations('ecf.types');
  const format = useFormatter();
  const sequences = useQuery({ queryKey: SEQUENCES_QUERY_KEY, queryFn: api.sequences });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('title')} description={t('description')} />
      {!sequences.data && <QueryStatus isPending={sequences.isPending} error={sequences.error} />}
      {sequences.data?.sequences.length === 0 && (
        <p className="rounded-xl border bg-card p-6 text-muted-foreground">{t('empty')}</p>
      )}
      {!!sequences.data?.sequences.length && (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('type')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('range')}
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium">
                  {t('next')}
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium">
                  {t('remaining')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {t('expiresOn')}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  <span className="sr-only">{t('usable')}</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {sequences.data.sequences.map((sequence) => (
                <tr key={sequence.id}>
                  <td className="px-4 py-3">
                    {`E${sequence.documentType} · ${tTypes(sequence.documentType)}`}
                  </td>
                  <td className="px-4 py-3 tabular-nums">
                    {format.number(sequence.rangeStart)}–{format.number(sequence.rangeEnd)}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {format.number(sequence.next)}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {format.number(sequence.remaining)}
                  </td>
                  <td className="px-4 py-3 tabular-nums">
                    {sequence.expiresOn
                      ? format.dateTime(new Date(`${sequence.expiresOn}T00:00:00Z`), {
                          dateStyle: 'medium',
                          timeZone: 'UTC',
                        })
                      : t('noExpiry')}
                  </td>
                  <td className="px-4 py-3">
                    <Badge variant={sequence.usable ? 'success' : 'neutral'}>
                      {sequence.usable ? t('usable') : t('notUsable')}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <RecordSequenceForm />
    </div>
  );
}

/** The e-NCF a number takes: `E`, the type and the number padded to 10 digits. */
const ncf = (documentType: EcfType, number: number) =>
  `E${documentType}${String(number).padStart(10, '0')}`;

function RecordSequenceForm() {
  const t = useTranslations('tenant.sequences');
  const tTypes = useTranslations('ecf.types');
  const queryClient = useQueryClient();
  const [documentType, setDocumentType] = useState<EcfType>('31');
  const [rangeStart, setRangeStart] = useState('');
  const [rangeEnd, setRangeEnd] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [recorded, setRecorded] = useState(false);
  // Checked here with the API's own schema first: empty or inverted ranges never reach the API.
  const { submit, pending, error, fieldErrors } = useSchemaSubmit(
    recordSequenceRequestSchema,
    async (range) => {
      await api.recordSequence(range);
      await queryClient.invalidateQueries({ queryKey: SEQUENCES_QUERY_KEY });
      setRangeStart('');
      setRangeEnd('');
      setExpiresOn('');
      setRecorded(true);
    },
  );

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setRecorded(false);
    await submit({ documentType, rangeStart, rangeEnd, expiresOn });
  }

  return (
    <form
      onSubmit={onSubmit}
      className="flex max-w-xl flex-col gap-4 rounded-xl border bg-card p-6"
      noValidate
    >
      <h2 className="font-semibold">{t('recordTitle')}</h2>
      <SelectField
        label={t('type')}
        value={documentType}
        onChange={(event) => setDocumentType(event.target.value as EcfType)}
        options={ECF_TYPES.map((type) => ({ value: type, label: `E${type} · ${tTypes(type)}` }))}
        error={fieldErrors.documentType}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label={t('rangeStart')}
          inputMode="numeric"
          placeholder="1"
          hint={t('rangeStartHint', { example: ncf(documentType, 1) })}
          value={rangeStart}
          onChange={(event) => setRangeStart(event.target.value)}
          error={fieldErrors.rangeStart}
          required
        />
        <FormField
          label={t('rangeEnd')}
          inputMode="numeric"
          placeholder="100"
          hint={t('rangeEndHint', { example: ncf(documentType, 100) })}
          value={rangeEnd}
          onChange={(event) => setRangeEnd(event.target.value)}
          error={fieldErrors.rangeEnd}
          required
        />
      </div>
      <FormField
        label={t('expiresOn')}
        type="date"
        hint={t('expiresHint')}
        value={expiresOn}
        onChange={(event) => setExpiresOn(event.target.value)}
        error={fieldErrors.expiresOn}
      />
      <Button type="submit" className="h-11 self-start" disabled={pending}>
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {pending ? t('recording') : t('record')}
      </Button>
      {recorded && <FormStatus>{t('recorded')}</FormStatus>}
      <FormError error={error} />
    </form>
  );
}
