import { TenantSecurity } from '@/components/tenant/tenant-security';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('security');

export default function SecurityPage() {
  return <TenantSecurity />;
}
