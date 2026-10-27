import { DocumentsList } from '@/components/tenant/billing/documents';
import { RequirePermission } from '@/components/tenant/can';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('documents');

export default function DocumentsPage() {
  return (
    <RequirePermission permission="billing.invoices.view">
      <DocumentsList />
    </RequirePermission>
  );
}
