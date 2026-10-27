import { getTranslations } from 'next-intl/server';
import { AuthCard } from '@/components/auth/auth-card';
import { ForgotPasswordForm } from '@/components/auth/forgot-password-form';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('forgotPassword');

export default async function ForgotPasswordPage() {
  const t = await getTranslations();
  return (
    <AuthCard
      surfaceLabel={t('shell.surface.tenant')}
      title={t('auth.forgotTitle')}
      description={t('auth.forgotDescription')}
    >
      <ForgotPasswordForm />
    </AuthCard>
  );
}
