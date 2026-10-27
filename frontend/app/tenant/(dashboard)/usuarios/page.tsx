import { RequirePermission } from '@/components/tenant/can';
import { UsersView } from '@/components/tenant/users/users-view';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('users');

export default function UsersPage() {
  return (
    <RequirePermission permission="billing.users">
      <UsersView />
    </RequirePermission>
  );
}
