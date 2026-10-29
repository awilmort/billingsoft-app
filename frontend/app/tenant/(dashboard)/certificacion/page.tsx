import { RequirePermission } from '@/components/tenant/can';
import { CertificationView } from '@/components/tenant/certification/certification-view';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('certification');

export default function CertificationPage() {
  return (
    <RequirePermission permission="billing.certification.manage">
      <CertificationView />
    </RequirePermission>
  );
}
