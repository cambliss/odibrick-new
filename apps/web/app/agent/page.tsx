import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { isPartnerPublicOnboardingEnabled, resolveWebAccessMode } from '@/lib/access-mode';
import { PartnerLandingView } from '@/components/partner-onboarding/partner-landing-view';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'For Real Estate Agents — Odibrick Partner Programme',
  description:
    'Apply as an Odibrick Agent partner. Complete mobile and email OTP verification and KYC review to receive partner portal activation.',
};

export default function AgentLandingPage() {
  if (resolveWebAccessMode() === 'PARTNER_ONBOARDING' && !isPartnerPublicOnboardingEnabled()) {
    redirect('/login');
  }
  return <PartnerLandingView role="agent" />;
}
