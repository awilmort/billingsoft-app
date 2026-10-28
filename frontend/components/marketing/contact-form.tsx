'use client';

import { Loader2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField, FormStatus, TextAreaField } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { marketingApi } from '@/lib/api';
import { useSubmit } from '@/lib/use-submit';

/**
 * The demo/information request (`POST /api/contact`): BillingSoft is notified and follows up. It
 * creates no account — there is no self-registration (Locked-in Decision #8).
 */
export function ContactForm({ privacyHref }: { privacyHref: string }) {
  const t = useTranslations('marketing.contact');
  const locale = useLocale();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');
  const [phone, setPhone] = useState('');
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState(false);
  const { submit, pending, error, fieldErrors } = useSubmit(marketingApi.contact);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await submit({ name, email, company, phone, message, locale })) setSent(true);
  }

  if (sent) {
    return (
      <div className="rounded-2xl border bg-card p-6 shadow-sm sm:p-8">
        <FormStatus>{t('sent')}</FormStatus>
      </div>
    );
  }

  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-4 rounded-2xl border bg-card p-6 shadow-sm sm:p-8"
      noValidate
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label={t('name')}
          autoComplete="name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          error={fieldErrors.name}
          required
        />
        <FormField
          label={t('email')}
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={fieldErrors.email}
          required
        />
        <FormField
          label={t('company')}
          autoComplete="organization"
          value={company}
          onChange={(event) => setCompany(event.target.value)}
          error={fieldErrors.company}
        />
        <FormField
          label={t('phone')}
          type="tel"
          autoComplete="tel"
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
          error={fieldErrors.phone}
        />
      </div>
      <TextAreaField
        label={t('message')}
        value={message}
        onChange={(event) => setMessage(event.target.value)}
        error={fieldErrors.message}
        required
      />
      <p className="text-sm text-muted-foreground">
        <a href={privacyHref} className="text-primary-deep underline underline-offset-4">
          {t('privacyNote')}
        </a>
      </p>
      <Button type="submit" size="lg" className="h-11 self-start" disabled={pending}>
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {pending ? t('sending') : t('submit')}
      </Button>
      <FormError error={error} />
    </form>
  );
}
