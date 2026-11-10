import { RequirePermission } from '@/components/tenant/can';
import { SubscriptionView } from '@/components/tenant/subscription/subscription-view';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('subscription');

export default function SubscriptionPage() {
  return (
    <RequirePermission permission="billing.subscription.manage">
      <SubscriptionView />
    </RequirePermission>
  );
}
