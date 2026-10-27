import { DashboardHome } from '@/components/tenant/dashboard-home';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('home');

export default function TenantHomePage() {
  return <DashboardHome />;
}
