import { describe, expect, it } from 'vitest';
import { accountSetupEmail, emailVerificationEmail, passwordResetEmail } from './auth.emails';

const origin = 'https://app.billingsoft.net';
const link = `${origin}/activar-cuenta?token=abc`;

describe('auth emails', () => {
  it('welcomes a new account by Organization, with the setup link in both parts', () => {
    const email = accountSetupEmail('ana@example.com', 'Ferretería Ñ & Co', link, origin);

    expect(email.subject).toBe('Su cuenta de BillingSoft está lista');
    expect(email.text).toContain('Ferretería Ñ & Co');
    expect(email.text).toContain(link);
    expect(email.html).toContain('Ferretería Ñ &amp; Co');
    expect(email.html).toContain(`href="${link}"`);
  });

  it('states the validity of each link', () => {
    expect(passwordResetEmail('a@b.c', link, origin).text).toContain('10 minutos');
    expect(emailVerificationEmail('a@b.c', link, origin).text).toContain('24 horas');
    expect(accountSetupEmail('a@b.c', 'Org', link, origin).text).toContain('72 horas');
  });

  it('tells a reader who did not ask for it to ignore the email', () => {
    expect(passwordResetEmail('a@b.c', link, origin).text).toContain('ignore este correo');
    expect(emailVerificationEmail('a@b.c', link, origin).text).toContain('ignore este correo');
  });
});
