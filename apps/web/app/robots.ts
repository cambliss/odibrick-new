import type { MetadataRoute } from 'next';

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://odibrick.com';
const partnerPortal = (process.env.APP_ACCESS_MODE ?? '').trim().toUpperCase() === 'PARTNER_ONBOARDING';

export default function robots(): MetadataRoute.Robots {
  // Restricted partner portal: disallow everything and publish no sitemap. Robots directives are
  // not access control — the API and route restrictions are.
  if (partnerPortal) {
    return { rules: [{ userAgent: '*', disallow: '/' }] };
  }
  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/properties', '/india'],
        // Signed-in surfaces and anything with personal data stays out of the index.
        disallow: ['/dashboard', '/login', '/register', '/api'],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
