import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { isPartnerPublicOnboardingEnabled, resolveWebAccessMode } from '@/lib/access-mode';
import { PartnerKycWizard } from '@/components/partner-onboarding/partner-kyc-wizard';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Apply as Agent — Partner KYC Application',
  description:
    'Six-step Agent partner KYC application with mobile and email verification. Account activation follows KYC approval.',
};

export default function AgentApplyPage() {
  if (resolveWebAccessMode() === 'PARTNER_ONBOARDING' && !isPartnerPublicOnboardingEnabled()) {
    redirect('/login');
  }
  return <PartnerKycWizard initialRole="AGENT" />;
}
