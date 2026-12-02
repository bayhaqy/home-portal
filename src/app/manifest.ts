import type { MetadataRoute } from 'next';
import { brandName } from '@/lib/brand';
import { defaultLocale, makeT } from '@/lib/i18n/core';

export const dynamic = 'force-dynamic';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: brandName(),
    short_name: brandName(),
    description: makeT(defaultLocale())('misc.manifest_desc'),
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#0a0a0a',
    icons: [
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
    ],
  };
}
