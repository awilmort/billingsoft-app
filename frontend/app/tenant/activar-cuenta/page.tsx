import { PasswordLinkPage } from '@/components/auth/password-link-page';
import { titleFrom } from '@/lib/metadata';
import type { SearchParams } from '@/lib/search-params';

export const generateMetadata = titleFrom('accountSetup');

/** Opened from the email a provisioned user receives to choose their first password. */
export default function AccountSetupPage({ searchParams }: { searchParams: SearchParams }) {
  return <PasswordLinkPage searchParams={searchParams} purpose="setup" />;
}
