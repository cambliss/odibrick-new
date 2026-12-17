import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { isPartnerPublicOnboardingEnabled, resolveWebAccessMode } from '@/lib/access-mode';
import { getPartnerInternalTesterStatus } from '@/lib/partner-internal-tester';
import { InternalTesterGate } from '@/components/partner-onboarding/internal-tester-gate';
import { PartnerKycWizard } from '@/components/partner-onboarding/partner-kyc-wizard';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Apply as Builder — Partner KYC Application',
  description:
    'Six-step Builder partner KYC application with mobile and email verification. Account activation follows KYC approval.',
};

export default async function BuilderApplyPage() {
  if (resolveWebAccessMode() === 'PARTNER_ONBOARDING' && !isPartnerPublicOnboardingEnabled()) {
    redirect('/login');
  }
  const testerStatus = await getPartnerInternalTesterStatus();
  if (testerStatus.internalTestingMode && !testerStatus.authorized) {
    return <InternalTesterGate roleLabel="Builder" />;
  }
  return (
    <>
      {testerStatus.internalTestingMode && !testerStatus.submissionEnabled && (
        <div
          role="status"
          className="border-b border-amber-500/30 bg-amber-950/90 px-4 py-2 text-center text-xs font-medium text-amber-200"
        >
          Internal Testing Mode: Mobile and Email OTP verification are active. KYC document uploads
          and final application submission are disabled server-side.
        </div>
      )}
      <PartnerKycWizard initialRole="BUILDER" />
    </>
  );
}
