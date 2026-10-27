import { InvoiceForm } from '@/components/tenant/billing/invoice-form';
import { RequirePermission } from '@/components/tenant/can';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('newDocument');

export default function NewDocumentPage() {
  return (
    <RequirePermission permission="billing.invoices.manage">
      <InvoiceForm />
    </RequirePermission>
  );
}
