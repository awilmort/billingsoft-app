import type { EmailMessage } from './email';

/** What a BillingSoft-branded email says; the layout decides how it looks. */
export interface EmailContent {
  /** The line mail clients show after the subject in the inbox list. */
  preheader: string;
  heading: string;
  paragraphs: string[];
  /** The one thing the reader should do. */
  action?: { label: string; url: string };
  /** Small print under the action: validity, "if this wasn't you". */
  note?: string;
}

// Brand tokens (brand/BRAND.md). Email clients cannot read the dashboard's CSS, so they are
// repeated here, as for the Open Graph images; keep them in step.
const COLOR = {
  page: '#EFF5F0',
  card: '#FFFFFF',
  text: '#0F2A1E',
  muted: '#46604F',
  action: '#1F6F4A',
  border: '#D8E5DC',
};
const FONT = "Rubik, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const LOGO_PATH = '/brand/billingsoft-logo-horizontal-color.png';
const LOGO_WIDTH = 160;
const LOGO_HEIGHT = 37;
const TAGLINE = 'Facturación sin complicaciones';

const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

function renderHtml(content: EmailContent, appOrigin: string): string {
  const { preheader, heading, paragraphs, action, note } = content;
  const paragraphStyle = `margin:0 0 16px;font-size:16px;line-height:24px;color:${COLOR.text};`;
  const smallStyle = `margin:0;font-size:13px;line-height:20px;color:${COLOR.muted};`;

  const body = paragraphs.map((p) => `<p style="${paragraphStyle}">${escapeHtml(p)}</p>`).join('');

  // A table cell with a background, not a styled link alone: Outlook ignores padding on links.
  const button = action
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;"><tr>
<td style="border-radius:8px;background:${COLOR.action};">
<a href="${escapeHtml(action.url)}" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:16px;font-weight:600;line-height:20px;color:#FFFFFF;text-decoration:none;border-radius:8px;">${escapeHtml(action.label)}</a>
</td></tr></table>
<p style="${smallStyle}margin-bottom:4px;">Si el botón no funciona, copie y pegue este enlace en su navegador:</p>
<p style="${smallStyle}word-break:break-all;margin-bottom:16px;"><a href="${escapeHtml(action.url)}" style="color:${COLOR.action};">${escapeHtml(action.url)}</a></p>`
    : '';

  const noteHtml = note
    ? `<p style="${smallStyle}border-top:1px solid ${COLOR.border};padding-top:16px;">${escapeHtml(note)}</p>`
    : '';

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(heading)}</title>
</head>
<body style="margin:0;padding:0;background:${COLOR.page};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${COLOR.page};">
<tr><td align="center" style="padding:32px 16px;font-family:${FONT};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
<tr><td style="padding:0 8px 20px;">
<img src="${escapeHtml(appOrigin)}${LOGO_PATH}" width="${LOGO_WIDTH}" height="${LOGO_HEIGHT}" alt="BillingSoft" style="display:block;border:0;height:auto;">
</td></tr>
<tr><td style="background:${COLOR.card};border:1px solid ${COLOR.border};border-radius:12px;padding:32px 32px 24px;font-family:${FONT};">
<h1 style="margin:0 0 16px;font-size:22px;line-height:30px;font-weight:600;color:${COLOR.text};">${escapeHtml(heading)}</h1>
${body}${button}${noteHtml}
</td></tr>
<tr><td style="padding:20px 8px 0;font-family:${FONT};${smallStyle}">
BillingSoft · ${TAGLINE}<br>Recibió este correo porque tiene una cuenta o una invitación en BillingSoft.
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

/** The same content for clients that show text only (and spam filters, which weigh it). */
function renderText({ heading, paragraphs, action, note }: EmailContent): string {
  const sections = [heading, ...paragraphs];
  if (action) sections.push(`${action.label}:\n${action.url}`);
  if (note) sections.push(note);
  sections.push(`BillingSoft · ${TAGLINE}`);
  return sections.join('\n\n');
}

/** A BillingSoft-branded email: HTML with a plain-text alternative. */
export function brandedEmail(
  to: string,
  subject: string,
  content: EmailContent,
  appOrigin: string,
): EmailMessage & { html: string } {
  return { to, subject, text: renderText(content), html: renderHtml(content, appOrigin) };
}
