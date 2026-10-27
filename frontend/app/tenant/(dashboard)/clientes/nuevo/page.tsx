import { CustomerForm } from '@/components/tenant/billing/customers';
import { RequirePermission } from '@/components/tenant/can';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('newCustomer');

export default function NewCustomerPage() {
  return (
    <RequirePermission permission="billing.customers.manage">
      <CustomerForm />
    </RequirePermission>
  );
}
