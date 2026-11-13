import { BillingPage } from '@/components/platform/billing/billing-page';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('billing');

export default function PlatformBillingPage() {
  return <BillingPage />;
}
