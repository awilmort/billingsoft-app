import { RequirePartner, RequirePermission } from '@/components/tenant/can';
import { PartnerOrganizations } from '@/components/tenant/partner/partner-organizations';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('partnerOrganizations');

export default function PartnerOrganizationsPage() {
  return (
    <RequirePermission permission="billing.subscription.manage">
      <RequirePartner>
        <PartnerOrganizations />
      </RequirePartner>
    </RequirePermission>
  );
}
