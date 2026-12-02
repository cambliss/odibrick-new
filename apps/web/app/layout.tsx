import type { Metadata } from 'next';
import localFont from 'next/font/local';
import './globals.css';

const display = localFont({
  src: [
    { path: './fonts/fraunces-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: './fonts/fraunces-latin-400-italic.woff2', weight: '400', style: 'italic' },
    { path: './fonts/fraunces-latin-500-italic.woff2', weight: '500', style: 'italic' },
    { path: './fonts/fraunces-latin-600-normal.woff2', weight: '600', style: 'normal' },
    { path: './fonts/fraunces-latin-700-normal.woff2', weight: '700', style: 'normal' },
  ],
  variable: '--font-display',
  display: 'swap',
});

const body = localFont({
  src: [
    { path: './fonts/ibm-plex-sans-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: './fonts/ibm-plex-sans-latin-500-normal.woff2', weight: '500', style: 'normal' },
    { path: './fonts/ibm-plex-sans-latin-600-normal.woff2', weight: '600', style: 'normal' },
  ],
  variable: '--font-body',
  display: 'swap',
});

const mono = localFont({
  src: [
    { path: './fonts/ibm-plex-mono-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: './fonts/ibm-plex-mono-latin-500-normal.woff2', weight: '500', style: 'normal' },
  ],
  variable: '--font-mono',
  display: 'swap',
});

const barlow = localFont({
  src: [
    { path: './fonts/barlow-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: './fonts/barlow-latin-500-normal.woff2', weight: '500', style: 'normal' },
    { path: './fonts/barlow-latin-600-normal.woff2', weight: '600', style: 'normal' },
  ],
  variable: '--font-barlow',
  display: 'swap',
});

const barlowCondensed = localFont({
  src: [
    { path: './fonts/barlow-semi-condensed-latin-500-normal.woff2', weight: '500', style: 'normal' },
    { path: './fonts/barlow-semi-condensed-latin-600-normal.woff2', weight: '600', style: 'normal' },
  ],
  variable: '--font-barlow-condensed',
  display: 'swap',
});

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://odibrick.com';
const partnerPortal = (process.env.APP_ACCESS_MODE ?? '').trim().toUpperCase() === 'PARTNER_ONBOARDING';

export const metadata: Metadata = partnerPortal
  ? {
      // Restricted partner portal: no public property metadata, no Open Graph, never indexed.
      metadataBase: new URL(siteUrl),
      title: { default: 'Odibrick partner portal', template: '%s · Odibrick' },
      description: 'Odibrick partner portal.',
      icons: { icon: '/brand/odibrick-monogram.png', apple: '/brand/odibrick-monogram.png' },
      robots: { index: false, follow: false, nocache: true },
    }
  : {
      metadataBase: new URL(siteUrl),
      title: {
        default: 'Odibrick — property, protected',
        template: '%s · Odibrick',
      },
      description:
        'Find a verified home, complete the agreement with a real lawyer, pay through a recorded ledger, and document the property from day one.',
      icons: {
        icon: '/brand/odibrick-monogram.png',
        apple: '/brand/odibrick-monogram.png',
      },
      openGraph: {
        type: 'website',
        siteName: 'Odibrick',
        locale: 'en_IN',
      },
      robots: { index: true, follow: true },
    };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en-IN"
      className={`${display.variable} ${body.variable} ${mono.variable} ${barlow.variable} ${barlowCondensed.variable}`}
    >
      <body>{children}</body>
    </html>
  );
}
