import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { isPartnerPublicOnboardingEnabled, resolveWebAccessMode } from '@/lib/access-mode';
import { PartnerLandingView } from '@/components/partner-onboarding/partner-landing-view';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'For Builders & Developers — Odibrick Partner Programme',
  description:
    'Apply as an Odibrick Builder partner. Complete mobile and email OTP verification, company & project RERA KYC review, and receive partner portal activation.',
};

export default function BuilderLandingPage() {
  if (resolveWebAccessMode() === 'PARTNER_ONBOARDING' && !isPartnerPublicOnboardingEnabled()) {
    redirect('/login');
  }
  return <PartnerLandingView role="builder" />;
}
