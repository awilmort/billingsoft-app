import { notFound } from 'next/navigation';

/** Any path no page of this surface matches: the surface's own 404, in its layout and language. */
export default function MissingPage() {
  notFound();
}
