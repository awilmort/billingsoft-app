import { getTranslations } from 'next-intl/server';
import { AuthCard } from '@/components/auth/auth-card';
import { AcceptInvitation } from '@/components/auth/accept-invitation';
import { titleFrom } from '@/lib/metadata';
import { singleSearchParam, type SearchParams } from '@/lib/search-params';

export const generateMetadata = titleFrom('acceptInvitation');

/** Opened from the invitation email: `?token=…`. */
export default async function AcceptInvitationPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const t = await getTranslations();
  const token = await singleSearchParam(searchParams, 'token');
  return (
    <AuthCard
      surfaceLabel={t('shell.surface.tenant')}
      title={t('invitation.title')}
      description={t('invitation.description')}
    >
      {token ? (
        <AcceptInvitation token={token} />
      ) : (
        <p className="text-sm text-destructive">{t('invitation.invalid')}</p>
      )}
    </AuthCard>
  );
}
