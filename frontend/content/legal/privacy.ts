import type { LegalDocument } from '@/content/legal/types';

/**
 * Privacy policy under Ley 172-13 (personal data protection). A draft written from how the system
 * actually handles data; it must be reviewed by a Dominican lawyer before launch. Keep both
 * languages in step.
 */
export const PRIVACY_POLICY: LegalDocument = {
  updated: '2026-10-30',
  es: [
    {
      heading: 'Quiénes somos',
      paragraphs: [
        'BillingSoft presta un servicio de facturación electrónica que genera, firma, transmite a la Dirección General de Impuestos Internos (DGII) y conserva comprobantes fiscales electrónicos (e-CF). Esta política explica cómo tratamos los datos personales conforme a la Ley No. 172-13 sobre Protección de Datos de Carácter Personal.',
      ],
    },
    {
      heading: 'Qué datos tratamos',
      paragraphs: [
        'Datos de cuenta: nombre, correo electrónico y la organización a la que pertenece cada usuario, además de registros de acceso (fecha, hora y dirección IP de los inicios de sesión) necesarios para la seguridad del servicio.',
        'Datos de los comprobantes: los que nuestros clientes incluyen en sus e-CF, como el nombre o razón social y el RNC o cédula de sus compradores. En este caso tratamos los datos por cuenta del cliente, que decide qué incluir en sus comprobantes.',
        'Datos de contacto: lo que usted nos envía por el formulario de contacto (nombre, correo, empresa, teléfono y mensaje).',
        'Credenciales del portal de certificación de la DGII: si usted elige la certificación automática, nos entrega la contraseña de su cuenta en ese portal. La guardamos cifrada, la usamos únicamente para iniciar sesión en su nombre y completar su certificación, y puede reemplazarla o pedir que la eliminemos en cualquier momento. Al entregarla, usted nos autoriza a actuar en el portal en su nombre.',
      ],
    },
    {
      heading: 'Para qué los usamos',
      paragraphs: [
        'Para prestar el servicio: autenticar a los usuarios, emitir, firmar, transmitir y conservar los comprobantes, e informar su estado.',
        'Para cumplir obligaciones legales, en particular las fiscales que exigen conservar los comprobantes y entregarlos a la DGII cuando lo solicite.',
        'Para proteger el servicio: detectar accesos indebidos y mantener un registro de auditoría de las operaciones sensibles, como cada firma digital.',
        'Para responder a quien nos escribe. No vendemos datos personales ni los usamos para publicidad de terceros.',
      ],
    },
    {
      heading: 'Con quién los compartimos',
      paragraphs: [
        'Con la DGII, a la que se transmiten los comprobantes por mandato legal.',
        'Con proveedores que nos prestan infraestructura —alojamiento, base de datos y envío de correo— bajo obligaciones de confidencialidad y seguridad. Algunos de estos proveedores procesan los datos en servidores ubicados en los Estados Unidos.',
        'Con autoridades, cuando una ley o una orden judicial lo exija.',
      ],
    },
    {
      heading: 'Cuánto tiempo los conservamos',
      paragraphs: [
        'Los comprobantes fiscales y sus registros asociados se conservan durante el plazo que exige la normativa tributaria, que tratamos como de al menos diez años. Durante ese plazo no pueden borrarse, aunque la organización deje de usar el servicio.',
        'Los datos de cuenta se conservan mientras la cuenta esté activa y, después, durante el tiempo necesario para atender obligaciones legales. Los mensajes de contacto, por el tiempo necesario para atender la solicitud y la relación comercial que resulte de ella.',
      ],
    },
    {
      heading: 'Cómo los protegemos',
      paragraphs: [
        'Cifrado en tránsito, contraseñas guardadas con algoritmos de derivación resistentes, sesiones que pueden revocarse de inmediato, aislamiento de los datos de cada organización, control de acceso por roles y un registro de auditoría. Los certificados digitales de los clientes se custodian cifrados y solo se usan dentro de un servicio de firma aislado.',
      ],
    },
    {
      heading: 'Cookies',
      paragraphs: [
        'Este sitio público no usa cookies de seguimiento ni de publicidad. La aplicación usa solo cookies necesarias: una de sesión, para mantenerle conectado de forma segura, y otra que recuerda el idioma que eligió.',
      ],
    },
    {
      heading: 'Sus derechos',
      paragraphs: [
        'Usted puede solicitar el acceso a sus datos, su rectificación, su cancelación o supresión y oponerse a su tratamiento, en los términos de la Ley 172-13. Para los datos incluidos en comprobantes de un cliente de BillingSoft, diríjase primero a ese cliente; le apoyaremos para atender su solicitud. Algunas solicitudes de supresión no pueden atenderse mientras la ley obligue a conservar los comprobantes.',
        'Para ejercer sus derechos o hacer preguntas sobre esta política, escríbanos desde la página de contacto.',
      ],
    },
    {
      heading: 'Cambios a esta política',
      paragraphs: [
        'Publicaremos aquí cualquier cambio, con su fecha de actualización. Si el cambio es importante, lo comunicaremos también a los clientes.',
      ],
    },
  ],
  en: [
    {
      heading: 'Who we are',
      paragraphs: [
        'BillingSoft provides an electronic invoicing service that generates, signs, submits to the Dominican tax authority (Dirección General de Impuestos Internos, DGII) and retains electronic tax documents (e-CF). This policy explains how we process personal data under Law No. 172-13 on the Protection of Personal Data.',
      ],
    },
    {
      heading: 'What data we process',
      paragraphs: [
        'Account data: the name, email and organization of each user, plus access records (date, time and IP address of sign-ins) needed to keep the service secure.',
        "Document data: whatever our customers include in their e-CF, such as their buyers' name or legal name and RNC or ID number. Here we process the data on the customer's behalf; the customer decides what its documents contain.",
        'Contact data: what you send us through the contact form (name, email, company, phone and message).',
        'DGII certification portal credentials: if you choose automated certification, you give us the password of your account in that portal. We store it encrypted, use it only to sign in on your behalf and complete your certification, and you can replace it or ask us to delete it at any time. By providing it, you authorize us to act in the portal on your behalf.',
      ],
    },
    {
      heading: 'What we use it for',
      paragraphs: [
        'To provide the service: authenticating users; issuing, signing, submitting and retaining documents; and reporting their status.',
        'To meet legal obligations, in particular the tax rules that require documents to be retained and handed to the DGII on request.',
        'To protect the service: detecting unauthorized access and keeping an audit log of sensitive operations, such as every digital signature.',
        'To reply to whoever writes to us. We do not sell personal data or use it for third-party advertising.',
      ],
    },
    {
      heading: 'Who we share it with',
      paragraphs: [
        'The DGII, to which documents are submitted as the law requires.',
        'Providers of our infrastructure — hosting, database and email delivery — under confidentiality and security obligations. Some of them process data on servers located in the United States.',
        'Authorities, when a law or a court order requires it.',
      ],
    },
    {
      heading: 'How long we keep it',
      paragraphs: [
        'Tax documents and their associated records are kept for the period tax rules require, which we treat as at least ten years. They cannot be deleted during that period, even if the organization stops using the service.',
        'Account data is kept while the account is active and, afterwards, for as long as legal obligations require. Contact messages, for as long as needed to handle the request and any business relationship that follows from it.',
      ],
    },
    {
      heading: 'How we protect it',
      paragraphs: [
        "Encryption in transit, passwords stored with resistant key-derivation algorithms, sessions that can be revoked instantly, isolation of each organization's data, role-based access control and an audit log. Customers' digital certificates are kept encrypted and only used inside an isolated signing service.",
      ],
    },
    {
      heading: 'Cookies',
      paragraphs: [
        'This public website uses no tracking or advertising cookies. The application uses only necessary cookies: a session cookie, to keep you signed in securely, and one that remembers the language you chose.',
      ],
    },
    {
      heading: 'Your rights',
      paragraphs: [
        'You may request access to your data, its rectification, its cancellation or erasure, and object to its processing, under Law 172-13. For data included in the documents of a BillingSoft customer, please contact that customer first; we will support them in handling your request. Some erasure requests cannot be fulfilled while the law requires the documents to be retained.',
        'To exercise your rights or ask about this policy, write to us from the contact page.',
      ],
    },
    {
      heading: 'Changes to this policy',
      paragraphs: [
        'We will publish any change here, with its update date. Significant changes will also be communicated to customers.',
      ],
    },
  ],
};
