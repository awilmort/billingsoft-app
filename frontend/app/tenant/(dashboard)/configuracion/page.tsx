import { RequirePermission } from '@/components/tenant/can';
import { OrganizationSettingsView } from '@/components/tenant/settings/organization-settings';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('settings');

export default function SettingsPage() {
  return (
    <RequirePermission permission="billing.settings.manage">
      <OrganizationSettingsView />
    </RequirePermission>
  );
}
