import { CertificateView } from '@/components/tenant/certificates/certificate-view';
import { RequirePermission } from '@/components/tenant/can';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('certificate');

export default function CertificatePage() {
  return (
    <RequirePermission permission="billing.certificates.manage">
      <CertificateView />
    </RequirePermission>
  );
}
