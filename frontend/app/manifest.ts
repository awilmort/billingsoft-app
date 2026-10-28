import type { MetadataRoute } from 'next';
import { BRAND_COLOR } from '@/lib/metadata';

/**
 * `/manifest.webmanifest` on every host: the name and icons a phone shows when a surface is added
 * to its home screen. `start_url` is relative, so each host opens its own surface.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'BillingSoft',
    short_name: 'BillingSoft',
    description: 'Facturación electrónica e-CF para República Dominicana.',
    lang: 'es-DO',
    start_url: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: BRAND_COLOR,
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
