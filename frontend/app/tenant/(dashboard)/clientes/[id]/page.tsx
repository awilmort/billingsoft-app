import { CustomerDetail } from '@/components/tenant/billing/customers';
import { RequirePermission } from '@/components/tenant/can';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('customer');

export default async function CustomerPage({ params }: PageProps<'/tenant/clientes/[id]'>) {
  const { id } = await params;
  return (
    <RequirePermission permission="billing.customers.manage">
      <CustomerDetail id={id} />
    </RequirePermission>
  );
}
