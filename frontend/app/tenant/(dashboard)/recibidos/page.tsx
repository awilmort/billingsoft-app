import { RequirePermission } from '@/components/tenant/can';
import { ReceivedList } from '@/components/tenant/received/received';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('received');

export default function ReceivedPage() {
  return (
    <RequirePermission permission="billing.received.view">
      <ReceivedList />
    </RequirePermission>
  );
}
