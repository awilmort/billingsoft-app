import { DocumentDetail } from '@/components/tenant/billing/documents';
import { RequirePermission } from '@/components/tenant/can';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('document');

export default async function DocumentPage({ params }: PageProps<'/tenant/comprobantes/[id]'>) {
  const { id } = await params;
  return (
    <RequirePermission permission="billing.invoices.view">
      <DocumentDetail id={id} />
    </RequirePermission>
  );
}
