import { SequencesView } from '@/components/tenant/billing/sequences-view';
import { RequirePermission } from '@/components/tenant/can';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('sequences');

export default function SequencesPage() {
  return (
    <RequirePermission permission="billing.sequences.manage">
      <SequencesView />
    </RequirePermission>
  );
}
