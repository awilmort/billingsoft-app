import type { LegalDocument } from '@/content/legal/types';

/**
 * Terms of service. A draft; it must be reviewed by a Dominican lawyer before launch, together with
 * the privacy policy. It must never claim a DGII certification or PSFE authorization that has not
 * been granted (implementation plan, Standing rules). Keep both languages in step.
 */
export const TERMS_OF_SERVICE: LegalDocument = {
  updated: '2026-10-06',
  es: [
    {
      heading: 'Aceptación',
      paragraphs: [
        'Estos términos rigen el uso de BillingSoft por las organizaciones que lo contratan y por los usuarios a los que esas organizaciones dan acceso. Al usar el servicio, usted los acepta en nombre propio y, si actúa por una organización, en nombre de ella.',
      ],
    },
    {
      heading: 'El servicio',
      paragraphs: [
        'BillingSoft genera, firma digitalmente, transmite a la DGII y conserva los comprobantes fiscales electrónicos (e-CF) que el cliente emite, desde la aplicación o mediante su API, e informa el estado de cada uno.',
        'El servicio no sustituye las obligaciones fiscales del cliente. El cliente sigue siendo el emisor de sus comprobantes y el responsable de su contenido ante la DGII.',
      ],
    },
    {
      heading: 'Cuentas y acceso',
      paragraphs: [
        'Las organizaciones se incorporan mediante un proceso acordado con BillingSoft; no existe registro público. Cada organización decide qué usuarios tienen acceso y con qué permisos.',
        'Cada usuario debe proteger sus credenciales y avisarnos de inmediato ante cualquier uso no autorizado. Podemos suspender un acceso para proteger el servicio o a la organización.',
      ],
    },
    {
      heading: 'Obligaciones del cliente',
      paragraphs: [
        'Proporcionar datos veraces y completos en sus comprobantes; mantener vigentes su certificado digital, sus secuencias autorizadas y las autorizaciones que la DGII le exige; y usar el servicio conforme a la ley.',
      ],
    },
    {
      heading: 'Certificado digital y firma',
      paragraphs: [
        'Cuando el cliente nos confía su certificado digital, lo custodiamos cifrado y lo usamos solamente para firmar los comprobantes que el cliente emite a través del servicio. Cada firma queda registrada, y el cliente puede consultar ese registro.',
      ],
    },
    {
      heading: 'Disponibilidad y contingencia',
      paragraphs: [
        'Trabajamos para que el servicio esté disponible de forma continua, con los compromisos de disponibilidad que se acuerden con cada cliente. Las interrupciones de los servicios de la DGII están fuera de nuestro control; ante ellas, el servicio aplica los procedimientos de contingencia previstos por la normativa vigente.',
      ],
    },
    {
      heading: 'Precios y pago',
      paragraphs: [
        'Los precios y condiciones de pago son los de la propuesta aceptada por el cliente. El impago puede dar lugar a la suspensión del servicio, previo aviso.',
      ],
    },
    {
      heading: 'Datos y confidencialidad',
      paragraphs: [
        'Los datos y comprobantes del cliente le pertenecen. Los tratamos de forma confidencial y según nuestra política de privacidad, y los conservamos durante los plazos que exige la ley.',
      ],
    },
    {
      heading: 'Propiedad intelectual',
      paragraphs: [
        'BillingSoft y su software son de nuestra propiedad. El cliente recibe un derecho de uso no exclusivo e intransferible mientras dure la relación.',
      ],
    },
    {
      heading: 'Responsabilidad',
      paragraphs: [
        'En la medida que la ley lo permita, nuestra responsabilidad total frente al cliente se limita a lo pagado por el servicio en los doce meses anteriores al hecho que la origine, y no alcanza daños indirectos ni lucro cesante. Nada en estos términos limita la responsabilidad que la ley no permita limitar.',
      ],
    },
    {
      heading: 'Suspensión y terminación',
      paragraphs: [
        'Cualquiera de las partes puede terminar la relación conforme a lo acordado. Al terminar, el cliente puede solicitar una copia de sus comprobantes; seguiremos conservándolos durante el plazo legal, sin que puedan borrarse antes.',
      ],
    },
    {
      heading: 'Ley aplicable',
      paragraphs: [
        'Estos términos se rigen por las leyes de la República Dominicana. Cualquier controversia se someterá a los tribunales competentes de Santo Domingo, Distrito Nacional.',
      ],
    },
    {
      heading: 'Cambios',
      paragraphs: [
        'Podemos actualizar estos términos. Publicaremos la nueva versión aquí, con su fecha, y avisaremos a los clientes de los cambios importantes con anticipación razonable.',
      ],
    },
  ],
  en: [
    {
      heading: 'Acceptance',
      paragraphs: [
        'These terms govern the use of BillingSoft by the organizations that subscribe to it and by the users those organizations give access to. By using the service you accept them on your own behalf and, if you act for an organization, on its behalf.',
      ],
    },
    {
      heading: 'The service',
      paragraphs: [
        'BillingSoft generates, digitally signs, submits to the DGII and retains the electronic tax documents (e-CF) the customer issues, from the application or through its API, and reports the status of each one.',
        "The service does not replace the customer's tax obligations. The customer remains the issuer of its documents and is responsible for their content before the DGII.",
      ],
    },
    {
      heading: 'Accounts and access',
      paragraphs: [
        'Organizations are onboarded through a process agreed with BillingSoft; there is no public sign-up. Each organization decides which users have access and with which permissions.',
        'Each user must protect their credentials and tell us immediately about any unauthorized use. We may suspend access to protect the service or the organization.',
      ],
    },
    {
      heading: 'Customer obligations',
      paragraphs: [
        'To provide truthful and complete data in its documents; to keep its digital certificate, its authorized sequences and the authorizations the DGII requires current; and to use the service lawfully.',
      ],
    },
    {
      heading: 'Digital certificate and signing',
      paragraphs: [
        'When the customer entrusts us with its digital certificate, we keep it encrypted and use it only to sign the documents the customer issues through the service. Every signature is logged, and the customer can review that log.',
      ],
    },
    {
      heading: 'Availability and contingency',
      paragraphs: [
        "We work to keep the service continuously available, with the availability commitments agreed with each customer. Outages of the DGII's services are beyond our control; during them, the service follows the contingency procedures the regulations provide for.",
      ],
    },
    {
      heading: 'Pricing and payment',
      paragraphs: [
        'Prices and payment terms are those of the proposal the customer accepted. Non-payment may lead to suspension of the service, after notice.',
      ],
    },
    {
      heading: 'Data and confidentiality',
      paragraphs: [
        "The customer's data and documents belong to the customer. We treat them confidentially and under our privacy policy, and retain them for the periods the law requires.",
      ],
    },
    {
      heading: 'Intellectual property',
      paragraphs: [
        'BillingSoft and its software are our property. The customer receives a non-exclusive, non-transferable right of use for the duration of the relationship.',
      ],
    },
    {
      heading: 'Liability',
      paragraphs: [
        'To the extent the law allows, our total liability to the customer is limited to the amount paid for the service in the twelve months before the event giving rise to it, and excludes indirect damages and lost profits. Nothing in these terms limits liability that the law does not allow to be limited.',
      ],
    },
    {
      heading: 'Suspension and termination',
      paragraphs: [
        'Either party may end the relationship as agreed. On termination, the customer may request a copy of its documents; we will keep retaining them for the legal period, and they cannot be deleted before then.',
      ],
    },
    {
      heading: 'Governing law',
      paragraphs: [
        'These terms are governed by the laws of the Dominican Republic. Any dispute will be submitted to the competent courts of Santo Domingo, Distrito Nacional.',
      ],
    },
    {
      heading: 'Changes',
      paragraphs: [
        'We may update these terms. We will publish the new version here, with its date, and give customers reasonable advance notice of significant changes.',
      ],
    },
  ],
};
