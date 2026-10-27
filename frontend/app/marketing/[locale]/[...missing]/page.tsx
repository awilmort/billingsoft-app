import { notFound } from 'next/navigation';

/** Any marketing path no page matches: the site's 404, in its language and layout. */
export default function MissingPage() {
  notFound();
}
