import type { LegalDocument } from '@/content/legal/types';

/**
 * Terms of service. A draft; it must be reviewed by a Dominican lawyer before launch, together with
 * the privacy policy. It must never claim a DGII certification or PSFE authorization that has not
 * been granted (implementation plan, Standing rules). Keep both languages in step.
 *
 * `updated` is the version Organizations accept (`TERMS_VERSION` in `@billingsoft/shared`): changing
 * the text means changing both, and every Organization is asked to accept again. The sections on
 * plans, recurring charges, the card fee, extra transactions and price changes are what the
 * checkout and the sign-up say they accept: keep them in step with what the product does.
 */
export const TERMS_OF_SERVICE: LegalDocument = {
  updated: '2026-11-29',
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
        'Una organización se registra por sí misma desde el sitio web, con una prueba gratuita, o es incorporada por un socio o por BillingSoft. Cada organización decide qué usuarios tienen acceso y con qué permisos.',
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
      heading: 'Planes, prueba gratuita y precios',
      paragraphs: [
        'BillingSoft ofrece planes con un precio mensual o anual, en pesos dominicanos, según se publica en la página de precios; cualquier impuesto que corresponda se muestra antes de pagar. La prueba gratuita dura 15 días, no requiere tarjeta e incluye hasta 20 documentos emitidos en producción (en el ambiente de pruebas de la DGII no hay límite). Al terminar, BillingSoft deja de emitir comprobantes para la organización hasta que contrate un plan y pague.',
      ],
    },
    {
      heading: 'Pago por adelantado y cobro recurrente',
      paragraphs: [
        'El plan se paga por adelantado con tarjeta. Se cobra el día en que la organización se suscribe y se renueva automáticamente el mismo día de cada mes (o de cada año, en el plan anual), por el mismo monto, hasta que la organización detenga la renovación. No se prorratean los periodos ni se devuelve lo que no se usó, salvo lo que la ley exija.',
        'La organización puede detener la renovación automática en cualquier momento desde su panel y seguirá usando el servicio hasta el final del periodo que ya pagó.',
      ],
    },
    {
      heading: 'Cargo por procesamiento del pago',
      paragraphs: [
        'Los pagos con tarjeta los procesa un tercero, que cobra un cargo por cada pago (hoy, 4.9 % del monto más una cantidad fija). Ese cargo lo paga la organización: se muestra como una línea aparte antes de pagar, en cada cobro y en el comprobante fiscal. El monto exacto se informa antes de cada pago y puede variar si el procesador cambia sus tarifas.',
      ],
    },
    {
      heading: 'Transacciones y transacciones adicionales',
      paragraphs: [
        'Cada plan incluye una cantidad de transacciones por cada mes calendario. Las transacciones se reinician el día 1 de cada mes, sin importar el día en que se cobra el plan; el mes en que empieza un plan tiene todas sus transacciones, aunque queden pocos días. Los comprobantes que la organización emite a producción durante la prueba gratuita no se descuentan de las transacciones de su plan. Cuando se agotan, la organización puede comprar transacciones adicionales: se pagan por adelantado, se acreditan al confirmarse el pago, no vencen y se usan solo cuando las del plan se agotan. Sin transacciones disponibles no se emiten más comprobantes hasta que se compren más o empiece un nuevo mes. Las organizaciones cuyo plan se paga por transferencia, por contrato o a través de un proveedor no se bloquean: las transacciones adicionales de cada mes se cobran en el primer cobro después de que el mes termina y, si el plan termina o cambia, en un cobro aparte.',
      ],
    },
    {
      heading: 'Cambios de plan',
      paragraphs: [
        'Cambiar de plan se cobra completo desde el día del cambio, y el ciclo de pago empieza ese día; el plan nuevo empieza ese día con todas sus transacciones. No hay prorrateo ni crédito por el plan anterior.',
      ],
    },
    {
      heading: 'Cambios de precio',
      paragraphs: [
        'BillingSoft puede actualizar los precios de sus planes. Avisará a la organización por correo con al menos 30 días de anticipación, y el nuevo precio se aplica cuando la organización lo confirma con una nueva suscripción. Si no lo confirma, su suscripción no se renovará después de la fecha del cambio.',
      ],
    },
    {
      heading: 'Falta de pago',
      paragraphs: [
        'Si un cobro no puede completarse, BillingSoft avisará a la organización y volverá a intentarlo. Si el periodo pagado termina y el pago no se recibe en los 3 días siguientes, BillingSoft deja de emitir comprobantes para la organización hasta que pague. Los comprobantes y datos ya emitidos siguen disponibles y se conservan conforme a la ley.',
      ],
    },
    {
      heading: 'Comprobante fiscal de los pagos',
      paragraphs: [
        'Por cada pago recibido, BillingSoft emite el comprobante fiscal electrónico (e-CF) correspondiente, por el monto exacto cobrado.',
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
        'An organization signs up on its own from the website, with a free trial, or is onboarded by a partner or by BillingSoft. Each organization decides which users have access and with which permissions.',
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
      heading: 'Plans, free trial and prices',
      paragraphs: [
        'BillingSoft offers plans at a monthly or annual price, in Dominican pesos, as published on the pricing page; any tax that applies is shown before you pay. The free trial lasts 15 days, requires no card and includes up to 20 documents issued in production (there is no limit in DGII’s test environment). When it ends, BillingSoft stops issuing documents for the organization until it subscribes to a plan and pays.',
      ],
    },
    {
      heading: 'Payment in advance and recurring charges',
      paragraphs: [
        'The plan is paid in advance by card. It is charged on the day the organization subscribes and renews automatically on the same day of every month (or every year, on the annual plan), for the same amount, until the organization stops the renewal. Periods are not prorated and what was not used is not refunded, except as the law requires.',
        'The organization can stop automatic renewal at any time from its dashboard and keeps using the service until the end of the period it already paid.',
      ],
    },
    {
      heading: 'Payment processing fee',
      paragraphs: [
        'Card payments are processed by a third party, which charges a fee on each payment (today, 4.9% of the amount plus a fixed amount). That fee is paid by the organization: it is shown as a separate line before paying, on each charge and on the tax document. The exact amount is shown before every payment and may change if the processor changes its rates.',
      ],
    },
    {
      heading: 'Transactions and extra transactions',
      paragraphs: [
        'Each plan includes a number of transactions for each calendar month. Transactions start again on the 1st of every month, whichever day the plan is charged; the month a plan starts in has all of its transactions, even if few days are left. Documents the organization issues to production during the free trial are not taken from its plan’s transactions. When they run out, the organization can buy extra transactions: they are paid in advance, credited when the payment is confirmed, never expire and are used only when the plan’s run out. With no transactions available, no more documents are issued until more are bought or a new month begins. Organizations whose plan is paid by bank transfer, by contract or through a provider are not blocked: each month’s extra transactions are charged in the first charge after the month ends and, if the plan ends or changes, in a charge of their own.',
      ],
    },
    {
      heading: 'Plan changes',
      paragraphs: [
        'Changing plan is charged in full from the day of the change, and the billing cycle starts that day; the new plan starts that day with all of its transactions. There is no proration and no credit for the previous plan.',
      ],
    },
    {
      heading: 'Price changes',
      paragraphs: [
        'BillingSoft may update the prices of its plans. It will tell the organization by email at least 30 days ahead, and the new price applies when the organization confirms it with a new subscription. If it does not confirm it, its subscription will not renew after the date of the change.',
      ],
    },
    {
      heading: 'Non-payment',
      paragraphs: [
        'If a charge cannot be completed, BillingSoft will tell the organization and try again. If the paid period ends and payment is not received within the following 3 days, BillingSoft stops issuing documents for the organization until it pays. Documents and data already issued remain available and are retained as the law requires.',
      ],
    },
    {
      heading: 'Tax document for payments',
      paragraphs: [
        'For each payment received, BillingSoft issues the corresponding electronic tax document (e-CF), for the exact amount charged.',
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
