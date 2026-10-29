# Email design

Two families of email, with different jobs and different amounts of BillingSoft in them.

| Family                                                      | Who receives it                                                             | Whose voice      | BillingSoft branding                             |
| ----------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------- | ------------------------------------------------ |
| **Platform** (implemented)                                  | Users of an Organization: account setup, password reset, email verification | BillingSoft      | Full: logo, tagline, brand colors                |
| **Customer-facing** (not built — no feature sends them yet) | The Organization's customers: invoice delivery, receipts, payment reminders | The Organization | Minimal: "Enviado con BillingSoft" in the footer |

## Platform emails (implemented)

`backend/src/lib/emailLayout.ts` renders one layout; `backend/src/modules/auth/auth.emails.ts` supplies the copy.

- **Structure**: logo → one white card (heading, short paragraphs, one button) → small print → footer. One action per email.
- **Trust signals**: the destination URL is printed under the button (people can check where it goes); the validity period is stated; every email says what to do if the reader did not ask for it; the organization name appears in the welcome email.
- **Brand**: Mist page `#EFF5F0`, white card, Forest `#1F6F4A` button with white text (6.1:1), Deep leaf text (13.9:1), Rubik with system-font fallbacks. Tokens are repeated in the layout because mail clients cannot read the dashboard's CSS (as for the Open Graph images) — keep them in step with `brand/BRAND.md`.
- **Compatibility**: table layout with inline styles (Outlook, Gmail); 560px wide, fluid below; button is a styled table cell (Outlook ignores padding on links); hidden preheader; logo is a PNG (`frontend/public/brand/billingsoft-logo-horizontal-color.png`, 2x resolution, served from `APP_ORIGIN/brand/…`) because Gmail and Outlook do not render SVG; explicit image dimensions and alt text; `lang="es"`.
- **Plain-text part**: every email is `multipart/alternative`. The text part carries the full content with the link on its own line (better deliverability, accessibility, and what log-transport development shows).
- **Dark mode**: the design declares `color-scheme: light`; the card stays white so the logo (dark text) is always on a light surface.
- **Escaping**: all interpolated values (organization names come from users) are HTML-escaped.

Not touched on purpose: internal emails (ops alerts, contact-form notification) stay plain text, and the certificate-expiry warning still uses plain text; moving the latter onto the layout is a one-function change when wanted.

### Before going live

1. Send from a domain with SPF, DKIM and DMARC aligned (Resend setup) — more important for trust than any visual change.
2. Verify the logo URL is public in production (`/brand/*` is excluded from the auth proxy because it has a file extension).
3. Open a real sample in Gmail, Outlook and Apple Mail (dev uses `EMAIL_TRANSPORT=log`, which shows the HTML in the log but does not render it).

## Customer-facing emails (design, to build with the invoice-sending feature)

Research summary (Stripe's invoice-email guidance, white-label invoicing tools such as Plutio and Practice Better, general sender-name guidance):

1. **The customer should recognize the sender, not BillingSoft.** A customer of "Ferretería Pérez" expects an email from Ferretería Pérez. A message from an unknown software brand reads as phishing, and an unexpected invoice email is exactly what people are trained to distrust.
2. **Sender name = the Organization's name** (`Ferretería Pérez <facturas@billingsoft.net>`), with `Reply-To` set to the Organization's own address so replies reach them. Platforms like Practice Better send from their own system and only change how the business is identified; that is the standard pattern.
3. **Subject states purpose and number**: `Factura E31… de Ferretería Pérez`.
4. **Body is plain**: the Organization's logo (if uploaded) or its name as text, a two-line message, the key facts (e-NCF, total, date), the PDF attached (and the signed XML, as the receiver's system may need it), and the Organization's contact details.
5. **BillingSoft appears once, small, in the footer**: "Enviado con BillingSoft". No BillingSoft logo, no BillingSoft colors in the body; the accent color is the Organization's (default neutral).
6. **Footer carries the Organization's legal identity** (razón social, RNC, address, phone) — it is what makes the email credible and, for fiscal documents, expected.
7. **Plan lever**: higher plans remove the "Enviado con BillingSoft" line and send from the Organization's own verified domain (SPF/DKIM per tenant). See `PRICING_STRATEGY.md`.

Implementation notes for when it is built: reuse `EmailMessage` (already carries `html` and `replyTo`); add a second layout function next to `brandedEmail` taking the Organization's name, logo, contact block and accent; add a `from` display-name override to `EmailMessage` (the sender currently has a single configured `EMAIL_FROM`). Do not build it before a feature sends it (YAGNI).

## Sources

- [Stripe — How to write an invoice email](https://stripe.com/resources/more/how-to-write-an-invoice-email)
- [Plutio — email template branding](https://help.plutio.com/help/email-template-branding)
- [Practice Better — white-label emails](https://help.practicebetter.io/hc/en-us/articles/360004489691)
- [Beehiiv — email sender name best practices](https://www.beehiiv.com/blog/email-sender-name-best-practices)
- [Mailgun — transactional HTML email templates](https://www.mailgun.com/blog/email/transactional-html-email-templates/)
- [Cleverence — HTML email requirements](https://www.cleverence.com/articles/oracle-documentation/html-email-code-requirements-4827/)
