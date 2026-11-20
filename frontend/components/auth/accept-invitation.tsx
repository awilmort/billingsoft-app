'use client';

import {
  acceptInvitationRequestSchema,
  canonicalEmail,
  PASSWORD_MIN_LENGTH,
  type InvitationPreview,
} from '@billingsoft/shared';
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { FormError, FormField, FormStatus } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { currentPath, withNext } from '@/lib/safe-next';
import { useSchemaSubmit } from '@/lib/use-schema-submit';

/**
 * What the link in an invitation e-mail opens. Nothing has been added yet: whoever holds the link
 * sees which organization invited them and decides.
 *
 * - No account (or one never activated): choosing a password creates it and accepts.
 * - An account: signing in as it is what accepts — the link alone never attaches an existing account
 *   to an organization, in case it was forwarded or leaked.
 */
export function AcceptInvitation({ token }: { token: string }) {
  const t = useTranslations('invitation');
  const [preview, setPreview] = useState<InvitationPreview | 'invalid'>();
  // The signed-in user's email; null when nobody is signed in; undefined until known.
  const [signedInAs, setSignedInAs] = useState<string | null>();
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const { submit, pending, error, fieldErrors } = useSchemaSubmit(
    acceptInvitationRequestSchema,
    api.acceptInvitation,
  );

  useEffect(() => {
    api.invitation(token).then(setPreview, () => setPreview('invalid'));
    api.me().then(
      (me) => setSignedInAs(me.user.email),
      () => setSignedInAs(null),
    );
  }, [token]);

  if (preview === undefined || (preview !== 'invalid' && signedInAs === undefined)) {
    return <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="…" />;
  }
  if (preview === 'invalid') {
    return <p className="text-sm text-destructive">{t('invalid')}</p>;
  }

  if (done) {
    return (
      <div className="flex flex-col gap-4">
        <FormStatus>{preview.needsPassword ? t('doneNew') : t('doneExisting')}</FormStatus>
        <Button asChild size="lg" className="h-11">
          <Link href={preview.needsPassword ? '/login' : '/'}>
            {preview.needsPassword ? t('signIn') : t('goHome')}
          </Link>
        </Button>
      </div>
    );
  }

  const intro = (
    <p className="text-sm">
      {t('invitedTo', { email: preview.email, organization: preview.organizationName })}
    </p>
  );
  const ignore = <p className="text-sm text-muted-foreground">{t('ignore')}</p>;

  const needsPassword = preview.needsPassword;
  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await submit(needsPassword ? { token, newPassword: password } : { token })) setDone(true);
  }

  if (preview.needsPassword) {
    return (
      <form onSubmit={accept} className="flex flex-col gap-4" noValidate>
        {intro}
        <p className="text-sm text-muted-foreground">{t('needPassword')}</p>
        <FormField
          label={t('password')}
          type="password"
          autoComplete="new-password"
          minLength={PASSWORD_MIN_LENGTH}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          error={fieldErrors.newPassword}
          required
        />
        <Button type="submit" size="lg" className="h-11" disabled={pending}>
          {pending && <Loader2 className="animate-spin" aria-hidden />}
          {t('createAndAccept')}
        </Button>
        <FormError error={error} />
        {ignore}
      </form>
    );
  }

  if (signedInAs === null) {
    return (
      <div className="flex flex-col gap-4">
        {intro}
        <p className="text-sm text-muted-foreground">{t('needSignIn')}</p>
        <Button asChild size="lg" className="h-11">
          <Link href={withNext('/login', currentPath())}>{t('signInToAccept')}</Link>
        </Button>
        {ignore}
      </div>
    );
  }

  if (signedInAs && canonicalEmail(signedInAs) !== canonicalEmail(preview.email)) {
    return (
      <div className="flex flex-col gap-4">
        {intro}
        <p role="alert" className="text-sm text-destructive">
          {t('wrongAccount', { email: preview.email })}
        </p>
        {ignore}
      </div>
    );
  }

  return (
    <form onSubmit={accept} className="flex flex-col gap-4" noValidate>
      {intro}
      <p className="text-sm text-muted-foreground">
        {t('signedInAs', { email: signedInAs ?? '' })}
      </p>
      <Button type="submit" size="lg" className="h-11" disabled={pending}>
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {pending ? t('accepting') : t('accept')}
      </Button>
      <FormError error={error} />
      {ignore}
    </form>
  );
}
