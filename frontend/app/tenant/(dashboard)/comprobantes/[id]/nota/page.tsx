import type { NoteType } from '@billingsoft/shared';
import { NoteForm } from '@/components/tenant/billing/note-form';
import { RequirePermission } from '@/components/tenant/can';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('newNote');

/** `?tipo=33` issues a debit note; anything else, a credit note. */
export default async function NewNotePage({
  params,
  searchParams,
}: PageProps<'/tenant/comprobantes/[id]/nota'>) {
  const [{ id }, { tipo }] = await Promise.all([params, searchParams]);
  const type: NoteType = tipo === '33' ? '33' : '34';
  return (
    <RequirePermission permission="billing.invoices.manage">
      <NoteForm documentId={id} type={type} />
    </RequirePermission>
  );
}
