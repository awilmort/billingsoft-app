import { PlatformSecurity } from '@/components/platform/platform-security';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('security');

export default function SecurityPage() {
  return <PlatformSecurity />;
}
