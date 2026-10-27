import { CustomersList } from '@/components/tenant/billing/customers';
import { RequirePermission } from '@/components/tenant/can';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('customers');

export default function CustomersPage() {
  return (
    <RequirePermission permission="billing.customers.manage">
      <CustomersList />
    </RequirePermission>
  );
}
