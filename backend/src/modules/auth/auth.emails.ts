import type { EmailMessage } from '../../lib/email';
import { brandedEmail } from '../../lib/emailLayout';

/** The emails the auth flows send, in Spanish (the product's default locale). */

export function passwordResetEmail(to: string, link: string, appOrigin: string): EmailMessage {
  return brandedEmail(
    to,
    'Restablezca su contraseña de BillingSoft',
    {
      preheader: 'Elija una nueva contraseña. El enlace vence en 10 minutos.',
      heading: 'Restablezca su contraseña',
      paragraphs: [
        'Recibimos una solicitud para restablecer la contraseña de su cuenta de BillingSoft.',
        'Use el botón para elegir una nueva. El enlace vence en 10 minutos.',
      ],
      action: { label: 'Elegir nueva contraseña', url: link },
      note: 'Si usted no lo solicitó, ignore este correo: su contraseña actual sigue siendo válida.',
    },
    appOrigin,
  );
}

export function emailVerificationEmail(to: string, link: string, appOrigin: string): EmailMessage {
  return brandedEmail(
    to,
    'Confirme su correo en BillingSoft',
    {
      preheader: 'Un clic para confirmar su correo. El enlace vence en 24 horas.',
      heading: 'Confirme su correo',
      paragraphs: [
        'Confirme que este es su correo para su cuenta de BillingSoft.',
        'El enlace vence en 24 horas.',
      ],
      action: { label: 'Confirmar mi correo', url: link },
      note: 'Si usted no creó esta cuenta, ignore este correo.',
    },
    appOrigin,
  );
}

export function accountSetupEmail(
  to: string,
  organizationName: string,
  link: string,
  appOrigin: string,
): EmailMessage {
  return brandedEmail(
    to,
    'Su cuenta de BillingSoft está lista',
    {
      preheader: `Elija su contraseña y empiece a facturar con ${organizationName}.`,
      heading: 'Bienvenido a BillingSoft',
      paragraphs: [
        `Ya creamos su acceso a BillingSoft para ${organizationName}.`,
        'Solo falta elegir su contraseña para entrar. El enlace vence en 72 horas.',
      ],
      action: { label: 'Elegir mi contraseña', url: link },
      note: 'Si el enlace vence, use "¿Olvidó su contraseña?" en la página de inicio de sesión y le enviaremos uno nuevo.',
    },
    appOrigin,
  );
}
