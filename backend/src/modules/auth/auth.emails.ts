import type { EmailMessage } from '../../lib/email';

/** The emails the auth flows send, in Spanish (the product's default locale). */

export function passwordResetEmail(to: string, link: string): EmailMessage {
  return {
    to,
    subject: 'Restablezca su contraseña de BillingSoft',
    text: [
      'Recibimos una solicitud para restablecer la contraseña de su cuenta de BillingSoft.',
      '',
      `Para elegir una nueva contraseña, abra este enlace (vence en 10 minutos): ${link}`,
      '',
      'Si usted no lo solicitó, ignore este correo: su contraseña actual sigue siendo válida.',
    ].join('\n'),
  };
}

export function emailVerificationEmail(to: string, link: string): EmailMessage {
  return {
    to,
    subject: 'Confirme su correo en BillingSoft',
    text: [
      'Confirme que este es su correo para su cuenta de BillingSoft.',
      '',
      `Abra este enlace (vence en 24 horas): ${link}`,
      '',
      'Si usted no creó esta cuenta, ignore este correo.',
    ].join('\n'),
  };
}

export function accountSetupEmail(
  to: string,
  organizationName: string,
  link: string,
): EmailMessage {
  return {
    to,
    subject: 'Su cuenta de BillingSoft está lista',
    text: [
      `Se creó su acceso a BillingSoft para ${organizationName}.`,
      '',
      `Para elegir su contraseña y entrar, abra este enlace (vence en 72 horas): ${link}`,
      '',
      'Si el enlace vence, use "¿Olvidó su contraseña?" en la página de inicio de sesión.',
    ].join('\n'),
  };
}
