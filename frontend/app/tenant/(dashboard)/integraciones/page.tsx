import { RequireApiAccess, RequirePermission } from '@/components/tenant/can';
import { IntegrationsView } from '@/components/tenant/integrations/integrations-view';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('integrations');

export default function IntegrationsPage() {
  return (
    <RequirePermission permission="billing.api.manage">
      <RequireApiAccess>
        <IntegrationsView />
      </RequireApiAccess>
    </RequirePermission>
  );
}
