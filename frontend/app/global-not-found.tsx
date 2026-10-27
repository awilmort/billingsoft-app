import type { Metadata } from 'next';
import { NotFoundScreen } from '@/components/not-found-screen';
import { RootDocument } from '@/components/root-document';
import { HTML_LANG } from '@/lib/i18n';

export const metadata: Metadata = { title: 'Página no encontrada · BillingSoft' };

/**
 * A URL no surface's routes match at all (each surface's own 404 covers its paths). Outside every
 * layout, so in the default language.
 */
export default function GlobalNotFound() {
  return (
    <RootDocument lang={HTML_LANG.es}>
      <NotFoundScreen locale="es" />
    </RootDocument>
  );
}
