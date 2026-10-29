import { describe, expect, it } from 'vitest';
import { brandedEmail, type EmailContent } from './emailLayout';

const content: EmailContent = {
  preheader: 'Elija su contraseña.',
  heading: 'Bienvenido',
  paragraphs: ['Primer párrafo.', 'Segundo párrafo.'],
  action: { label: 'Entrar', url: 'https://app.billingsoft.net/activar-cuenta?token=a%2Bb&x=1' },
  note: 'Si no fue usted, ignore este correo.',
};
const origin = 'https://app.billingsoft.net';

describe('brandedEmail', () => {
  it('addresses the message and keeps the subject', () => {
    const email = brandedEmail('ana@example.com', 'Asunto', content, origin);

    expect(email).toMatchObject({ to: 'ana@example.com', subject: 'Asunto' });
  });

  it('renders the logo from the dashboard origin, with alt text', () => {
    const { html } = brandedEmail('a@b.c', 's', content, origin);

    expect(html).toContain(`src="${origin}/brand/billingsoft-logo-horizontal-color.png"`);
    expect(html).toContain('alt="BillingSoft"');
  });

  it('renders the heading, paragraphs, hidden preheader and note', () => {
    const { html } = brandedEmail('a@b.c', 's', content, origin);

    for (const part of [
      'Bienvenido',
      'Primer párrafo.',
      'Segundo párrafo.',
      'Elija su contraseña.',
    ]) {
      expect(html).toContain(part);
    }
    expect(html).toContain('display:none');
    expect(html).toContain('Si no fue usted, ignore este correo.');
  });

  it('renders the action as a button and as a visible fallback link', () => {
    const { html } = brandedEmail('a@b.c', 's', content, origin);
    const url = 'https://app.billingsoft.net/activar-cuenta?token=a%2Bb&amp;x=1';

    expect(html.split(`href="${url}"`)).toHaveLength(3);
    expect(html).toContain('>Entrar</a>');
  });

  it('omits the button and note when there is no action or note', () => {
    const { html, text } = brandedEmail(
      'a@b.c',
      's',
      { preheader: 'p', heading: 'h', paragraphs: ['x'] },
      origin,
    );

    expect(html).not.toContain('<a ');
    expect(text).toBe('h\n\nx\n\nBillingSoft · Facturación sin complicaciones');
  });

  it('escapes content so a name cannot inject markup', () => {
    const { html } = brandedEmail(
      'a@b.c',
      's',
      { ...content, paragraphs: ['<script>alert(1)</script> & "co"'] },
      origin,
    );

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;co&quot;');
  });

  it('writes a plain-text alternative with the link on its own line, unescaped', () => {
    const { text } = brandedEmail('a@b.c', 's', content, origin);

    expect(text).toContain('Entrar:\nhttps://app.billingsoft.net/activar-cuenta?token=a%2Bb&x=1\n');
    expect(text).toContain('Primer párrafo.');
    expect(text).toContain('Si no fue usted, ignore este correo.');
  });

  it('is a complete Spanish HTML document', () => {
    const { html } = brandedEmail('a@b.c', 's', content, origin);

    expect(html).toMatch(/^<!DOCTYPE html>\n<html lang="es">/);
    expect(html).toContain('<meta charset="utf-8">');
  });
});
