import { redirect } from 'next/navigation';
import { ORGANIZATIONS_PATH } from '@/lib/platform-routes';

/** The console opens on its Organizations. */
export default function PlatformHomePage() {
  redirect(ORGANIZATIONS_PATH);
}
