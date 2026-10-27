import { RequirePermission } from '@/components/tenant/can';
import { RolesView } from '@/components/tenant/roles-view';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('roles');

/** Same permission as the catalog endpoint it reads (`GET /api/permissions`). */
export default function RolesPage() {
  return (
    <RequirePermission permission="billing.roles">
      <RolesView />
    </RequirePermission>
  );
}
