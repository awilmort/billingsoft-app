import { OrganizationsList } from '@/components/platform/organizations-list';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('organizations');

export default function OrganizationsPage() {
  return <OrganizationsList />;
}
