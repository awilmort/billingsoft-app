'use client';

import { contactRequestSchema } from '@billingsoft/shared';
import { Loader2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField, FormStatus, TextAreaField } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { marketingApi } from '@/lib/api';
import { useSchemaSubmit } from '@/lib/use-schema-submit';
import { useTurnstile } from '@/lib/use-turnstile';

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
  // Destructured: `mount` is a ref, and the rest is plain state.
  const { mount, token, reset, enabled, ready } = useTurnstile('contact');
  const { submit, pending, error, fieldErrors } = useSchemaSubmit(
    contactRequestSchema,
    marketingApi.contact,
  );

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const sentOk = await submit({
      name,
      email,
      company,
      phone,
      message,
      locale,
      turnstileToken: token,
    });
    reset(); // a proof works once
    if (sentOk) setSent(true);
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
      {enabled && <div ref={mount} />}
      <Button type="submit" size="lg" className="h-11 self-start" disabled={pending || !ready}>
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {pending ? t('sending') : t('submit')}
      </Button>
      <FormError error={error} />
    </form>
  );
}
