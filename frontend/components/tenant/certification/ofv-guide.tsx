import { useTranslations } from 'next-intl';

/** The screenshots of the Oficina Virtual, in the order of the steps they show (public/certification/ofv). */
const STEPS = [
  { id: 'menu', images: ['1-menu'] },
  { id: 'start', images: ['2-intro'] },
  { id: 'representative', images: ['3-representative'] },
  { id: 'submit', images: ['4a-summary', '4b-submit'] },
  { id: 'inbox', images: ['5a-inbox'] },
  { id: 'message', images: ['5b-message'] },
] as const;

/** How to ask DGII to become an electronic issuer in the Oficina Virtual, and to get the portal's password. */
export function OfvGuide() {
  const t = useTranslations('tenant.certification.automated.guide');
  return (
    <section aria-labelledby="ofv-guide" className="flex flex-col gap-4">
      <div>
        <h3 id="ofv-guide" className="text-lg font-semibold">
          {t('heading')}
        </h3>
        <p className="text-sm text-muted-foreground">{t('intro')}</p>
      </div>
      <ol className="flex flex-col gap-6">
        {STEPS.map(({ id, images }, index) => (
          <li key={id} className="flex flex-col gap-2">
            <h4 className="font-medium">
              {index + 1}. {t(`steps.${id}.title`)}
            </h4>
            <p className="text-sm">{t(`steps.${id}.body`)}</p>
            {images.map((image) => (
              <img
                key={image}
                src={`/certification/ofv/${image}.png`}
                alt={t(`steps.${id}.alt`)}
                width={963}
                height={846}
                loading="lazy"
                className="max-w-full rounded-lg border"
              />
            ))}
          </li>
        ))}
      </ol>
    </section>
  );
}
