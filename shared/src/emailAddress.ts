/**
 * What makes two e-mail addresses the same mailbox, so one person cannot become several accounts
 * with `name+1@gmail.com`, `n.a.m.e@gmail.com`, … The address as typed is still what is stored and
 * written to; the canonical form is only compared.
 *
 * Only rules every provider documents are applied: Gmail ignores dots and everything after a `+`;
 * a few others ignore the `+tag` alone. A custom domain (Google Workspace included) cannot be
 * judged from outside, so it is compared as typed.
 */

/** Gmail's two domains: the same mailboxes. */
const GMAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com']);

/** Providers that deliver `name+tag@domain` to `name@domain`. */
const PLUS_TAG_DOMAINS = new Set([
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'fastmail.com',
  'hey.com',
]);

/** `email` reduced to the form two aliases of one mailbox share. Expects a well-formed address. */
export function canonicalEmail(email: string): string {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf('@');
  if (at < 1) return address;

  let local = address.slice(0, at);
  let domain = address.slice(at + 1);

  if (GMAIL_DOMAINS.has(domain)) {
    domain = 'gmail.com';
    local = local.split('+')[0]!.replaceAll('.', '');
  } else if (PLUS_TAG_DOMAINS.has(domain)) {
    local = local.split('+')[0]!;
  }
  return `${local}@${domain}`;
}

/**
 * Well-known throwaway-inbox services. A trial opened from one cannot be told apart from a bot's,
 * and nobody can be written to afterwards. Not exhaustive — a determined person finds another — it
 * stops the cheap path.
 */
const DISPOSABLE_DOMAINS = new Set([
  '10minutemail.com',
  '10minutemail.net',
  'burnermail.io',
  'discard.email',
  'dispostable.com',
  'emailondeck.com',
  'fakeinbox.com',
  'getnada.com',
  'grr.la',
  'guerrillamail.biz',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.net',
  'guerrillamail.org',
  'guerrillamailblock.com',
  'maildrop.cc',
  'mailinator.com',
  'mailnesia.com',
  'mintemail.com',
  'moakt.com',
  'mohmal.com',
  'mytemp.email',
  'sharklasers.com',
  'spamgourmet.com',
  'temp-mail.org',
  'tempail.com',
  'tempmail.com',
  'tempmailo.com',
  'throwawaymail.com',
  'tmpeml.com',
  'tmpmail.org',
  'trashmail.com',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
]);

/** Whether `email` is at a throwaway-inbox service (or a subdomain of one). */
export function isDisposableEmail(email: string): boolean {
  const domain = email.trim().toLowerCase().split('@').at(-1) ?? '';
  const labels = domain.split('.');
  // `x.mailinator.com` counts too: check every suffix of the domain.
  return labels.some((_, index) => DISPOSABLE_DOMAINS.has(labels.slice(index).join('.')));
}
