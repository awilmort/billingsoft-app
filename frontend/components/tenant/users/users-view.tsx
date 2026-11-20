'use client';

import {
  inviteUserRequestSchema,
  type Invitation,
  type RoleChoice,
  type TeamMember,
} from '@billingsoft/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, UserPlus } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import type { z } from 'zod';
import { FormError, FormField, FormStatus, SelectField } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/shell/page-header';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { useTenantSession } from '@/components/tenant/tenant-session';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useApiForm } from '@/lib/use-api-form';
import { useSubmit } from '@/lib/use-submit';

const TEAM_QUERY_KEY = ['team'] as const;

/** The Organization's users: who is in, with which role, and inviting more. */
export function UsersView() {
  const t = useTranslations('tenant.users');
  const team = useQuery({ queryKey: TEAM_QUERY_KEY, queryFn: api.team });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('title')} description={t('description')} />
      {!team.data && <QueryStatus isPending={team.isPending} error={team.error} />}
      {team.data && (
        <>
          <InviteForm roles={team.data.roles} />
          {team.data.invitations.length > 0 && (
            <InvitationsTable invitations={team.data.invitations} />
          )}
          <div className="overflow-x-auto rounded-xl border bg-card">
            <table className="w-full text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">
                    {t('name')}
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    {t('role')}
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    {t('status')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {team.data.members.map((member) => (
                  <MemberRow key={member.userId} member={member} roles={team.data.roles} />
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

interface InviteValues {
  name: string;
  email: string;
  roleId: string;
}

function InviteForm({ roles }: { roles: RoleChoice[] }) {
  const t = useTranslations('tenant.users');
  const queryClient = useQueryClient();
  const [invitedEmail, setInvitedEmail] = useState<string>();
  const { form, error, submitWith, pending } = useApiForm<
    InviteValues,
    z.output<typeof inviteUserRequestSchema>
  >(inviteUserRequestSchema, { defaultValues: { name: '', email: '', roleId: '' } });
  const { errors } = form.formState;

  const onSubmit = submitWith(async (request) => {
    setInvitedEmail(undefined);
    setInvitedEmail((await api.inviteUser(request)).invitation.email);
    form.reset();
    await queryClient.invalidateQueries({ queryKey: TEAM_QUERY_KEY });
  });

  return (
    <form
      onSubmit={onSubmit}
      className="grid gap-4 rounded-xl border bg-card p-6 sm:grid-cols-2"
      noValidate
    >
      <h2 className="font-semibold sm:col-span-2">{t('inviteTitle')}</h2>
      <FormField
        label={t('name')}
        {...form.register('name')}
        error={errors.name?.message}
        required
      />
      <FormField
        label={t('email')}
        type="email"
        {...form.register('email')}
        error={errors.email?.message}
        required
      />
      <SelectField
        label={t('role')}
        {...form.register('roleId')}
        options={[
          { value: '', label: t('chooseRole') },
          ...roles.map((role) => ({ value: role.id, label: role.name })),
        ]}
        error={errors.roleId?.message}
      />
      <Button type="submit" className="h-11 self-end justify-self-start" disabled={pending}>
        {pending ? <Loader2 className="animate-spin" aria-hidden /> : <UserPlus aria-hidden />}
        {pending ? t('inviting') : t('invite')}
      </Button>
      {invitedEmail && (
        <div className="sm:col-span-2">
          {/* The same words whether or not the address has an account: the API never says. */}
          <FormStatus>{t('invited', { email: invitedEmail })}</FormStatus>
        </div>
      )}
      <div className="sm:col-span-2">
        <FormError error={error} />
      </div>
    </form>
  );
}

/** Invitations waiting for an answer: sent again, or cancelled (their link stops working). */
function InvitationsTable({ invitations }: { invitations: Invitation[] }) {
  const t = useTranslations('tenant.users');
  return (
    <div className="flex flex-col gap-2">
      <h2 className="font-semibold">{t('invitationsTitle')}</h2>
      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-left text-sm">
          <thead className="border-b text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">
                {t('name')}
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                {t('role')}
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                {t('status')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {invitations.map((invitation) => (
              <InvitationRow key={invitation.id} invitation={invitation} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function InvitationRow({ invitation }: { invitation: Invitation }) {
  const t = useTranslations('tenant.users');
  const format = useFormatter();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: TEAM_QUERY_KEY });
  const resend = useSubmit(async () => {
    await api.inviteUser({
      name: invitation.name,
      email: invitation.email,
      roleId: invitation.roleId,
    });
    await refresh();
  });
  const cancel = useSubmit(async () => {
    await api.revokeInvitation(invitation.id);
    await refresh();
  });
  const busy = resend.pending || cancel.pending;

  return (
    <tr>
      <td className="px-4 py-3">
        {invitation.name}
        <span className="block text-muted-foreground">{invitation.email}</span>
      </td>
      <td className="px-4 py-3">{invitation.roleName}</td>
      <td className="px-4 py-3">
        <span className="flex flex-wrap items-center gap-2">
          <Badge variant="warning">
            {t('invitationExpires', {
              date: format.dateTime(new Date(invitation.expiresAt), { dateStyle: 'medium' }),
            })}
          </Badge>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void resend.submit()}>
            {t('resend')}
          </Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void cancel.submit()}>
            {t('cancelInvitation')}
          </Button>
        </span>
        <FormError error={resend.error ?? cancel.error} />
      </td>
    </tr>
  );
}

function MemberRow({ member, roles }: { member: TeamMember; roles: RoleChoice[] }) {
  const t = useTranslations('tenant.users');
  const queryClient = useQueryClient();
  const { me } = useTenantSession();
  const change = useSubmit(async (changes: Parameters<typeof api.updateMember>[1]) => {
    await api.updateMember(member.userId, changes);
    await queryClient.invalidateQueries({ queryKey: TEAM_QUERY_KEY });
  });
  // The owner's membership and one's own are never changed here (the API refuses both).
  const locked = member.isOrgOwner || member.userId === me.user.id;

  return (
    <tr>
      <td className="px-4 py-3">
        {member.name}
        <span className="block text-muted-foreground">{member.email}</span>
      </td>
      <td className="px-4 py-3">
        {locked ? (
          <span className="flex flex-wrap items-center gap-2">
            {member.roleName}
            {member.isOrgOwner && <Badge>{t('owner')}</Badge>}
          </span>
        ) : (
          <SelectField
            label={t('roleOf', { name: member.name })}
            value={member.roleId}
            onChange={(event) => void change.submit({ roleId: event.target.value })}
            disabled={change.pending}
            options={roles.map((role) => ({ value: role.id, label: role.name }))}
          />
        )}
        <FormError error={change.error} />
      </td>
      <td className="px-4 py-3">
        <span className="flex flex-wrap items-center gap-2">
          <Badge variant={member.isActive ? (member.pending ? 'warning' : 'success') : 'neutral'}>
            {member.isActive ? (member.pending ? t('pending') : t('active')) : t('inactive')}
          </Badge>
          {!locked && (
            <Button
              variant="outline"
              size="sm"
              disabled={change.pending}
              onClick={() => void change.submit({ isActive: !member.isActive })}
            >
              {member.isActive ? t('deactivate') : t('reactivate')}
            </Button>
          )}
        </span>
      </td>
    </tr>
  );
}
