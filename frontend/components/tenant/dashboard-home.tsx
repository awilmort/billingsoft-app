'use client';

import { useTranslations } from 'next-intl';
import { ApiStatus } from '@/components/api-status';
import { FormError, FormStatus } from '@/components/auth/form-parts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Can } from '@/components/tenant/can';
import { SubscriptionCard } from '@/components/tenant/subscription-card';
import { OnboardingBanner } from '@/components/tenant/onboarding/onboarding-banner';
import { DashboardSummary } from '@/components/tenant/dashboard-summary';
import { useRoleName } from '@/components/tenant/role-name';
import { useTenantSession } from '@/components/tenant/tenant-session';
import { api } from '@/lib/api';
import { useSubmit } from '@/lib/use-submit';
import { useState } from 'react';

/** The dashboard's home: who is signed in, for which Organization and role, and system status. */
export function DashboardHome() {
  const t = useTranslations('tenant.home');
  const { me, organization } = useTenantSession();
  const roleName = useRoleName(organization.role);
  const [verificationSent, setVerificationSent] = useState(false);
  const verification = useSubmit(api.requestEmailVerification);

  async function sendVerification() {
    if (await verification.submit()) setVerificationSent(true);
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          {t('greeting', { name: me.user.name })}
        </h1>
        <p className="text-muted-foreground">
          {t('description', { organization: organization.razonSocial })}
        </p>
      </div>

      <OnboardingBanner />

      <Can permission="billing.subscription.manage">
        <SubscriptionCard />
      </Can>

      <DashboardSummary />

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t('account')}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 text-sm">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
              <dt className="text-muted-foreground">{t('role')}</dt>
              <dd className="flex flex-wrap items-center gap-2">
                {roleName}
                {organization.isOrgOwner && <Badge>{t('owner')}</Badge>}
              </dd>
              <dt className="text-muted-foreground">RNC</dt>
              <dd className="tabular-nums">{organization.rnc}</dd>
            </dl>
            {!me.user.emailVerified && (
              <div className="flex flex-col gap-2 rounded-lg bg-muted p-3">
                <p>{t('unverifiedEmail')}</p>
                {verificationSent ? (
                  <FormStatus>{t('verificationSent')}</FormStatus>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    onClick={() => void sendVerification()}
                    disabled={verification.pending}
                  >
                    {t('sendVerification')}
                  </Button>
                )}
                <FormError error={verification.error} />
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('status')}</CardTitle>
          </CardHeader>
          <CardContent>
            <ApiStatus />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
