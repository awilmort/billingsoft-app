import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { createEmailSender, logEmailSender, resendEmailSender } from './email';

const message = { to: 'ana@example.com', subject: 'Hola', text: 'Cuerpo' };

describe('resendEmailSender', () => {
  it("posts the message to Resend's API with the key and sender", async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));

    await resendEmailSender('re_key', 'BillingSoft <no-reply@billingsoft.net>', fetchFn).send(
      message,
    );

    expect(fetchFn).toHaveBeenCalledWith('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer re_key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'BillingSoft <no-reply@billingsoft.net>',
        to: ['ana@example.com'],
        subject: 'Hola',
        text: 'Cuerpo',
      }),
    });
  });

  it("passes a Reply-To address as Resend's reply_to", async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));

    await resendEmailSender('re_key', 'from', fetchFn).send({
      ...message,
      replyTo: 'visitante@example.com',
    });

    const init = fetchFn.mock.calls[0]![1] as RequestInit;
    expect(JSON.parse(init.body as string)).toMatchObject({ reply_to: 'visitante@example.com' });
  });

  it('sends attachments to Resend as base64, and nothing when there are none', async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    const sender = resendEmailSender('re_key', 'from', fetchFn);

    await sender.send({
      ...message,
      attachments: [{ filename: 'e-cf.pdf', content: Buffer.from('%PDF-1.7') }],
    });
    await sender.send({ ...message, attachments: [] });

    const sent = fetchFn.mock.calls.map(
      ([, init]) => JSON.parse((init as RequestInit).body as string) as Record<string, unknown>,
    );
    expect(sent[0]!.attachments).toEqual([
      { filename: 'e-cf.pdf', content: Buffer.from('%PDF-1.7').toString('base64') },
    ]);
    expect(sent[1]).not.toHaveProperty('attachments');
  });

  it('sends the HTML version alongside the text when there is one', async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));

    await resendEmailSender('re_key', 'from', fetchFn).send({ ...message, html: '<p>Cuerpo</p>' });

    const init = fetchFn.mock.calls[0]![1] as RequestInit;
    expect(JSON.parse(init.body as string)).toMatchObject({
      text: 'Cuerpo',
      html: '<p>Cuerpo</p>',
    });
  });

  it('throws when Resend refuses the email', async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response('{}', { status: 422 }));

    await expect(resendEmailSender('re_key', 'from', fetchFn).send(message)).rejects.toThrow(/422/);
  });
});

describe('logEmailSender', () => {
  it('writes the whole message to the log', async () => {
    const logger = pino({ level: 'silent' });
    const info = vi.spyOn(logger, 'info');

    await logEmailSender(logger).send(message);

    expect(info).toHaveBeenCalledWith({ email: message }, 'Email not sent (EMAIL_TRANSPORT=log)');
  });
});

describe('createEmailSender', () => {
  it('picks the transport from the configuration', async () => {
    const logger = pino({ level: 'silent' });
    const info = vi.spyOn(logger, 'info');

    await createEmailSender({ EMAIL_TRANSPORT: 'log' }, logger).send(message);

    expect(info).toHaveBeenCalled();
  });
});
