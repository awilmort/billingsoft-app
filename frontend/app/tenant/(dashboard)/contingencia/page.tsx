import { RequirePermission } from '@/components/tenant/can';
import { ContingencyView } from '@/components/tenant/contingency/contingency-view';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('contingency');

export default function ContingencyPage() {
  return (
    <RequirePermission permission="billing.contingency.manage">
      <ContingencyView />
    </RequirePermission>
  );
}
