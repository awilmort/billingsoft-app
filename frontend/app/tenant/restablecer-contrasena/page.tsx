import { PasswordLinkPage } from '@/components/auth/password-link-page';
import { titleFrom } from '@/lib/metadata';
import type { SearchParams } from '@/lib/search-params';

export const generateMetadata = titleFrom('resetPassword');

/** Opened from the password-reset email. */
export default function ResetPasswordPage({ searchParams }: { searchParams: SearchParams }) {
  return <PasswordLinkPage searchParams={searchParams} purpose="reset" />;
}
