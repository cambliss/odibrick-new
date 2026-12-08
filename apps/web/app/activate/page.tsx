import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { isPartnerPublicOnboardingEnabled, resolveWebAccessMode } from '@/lib/access-mode';
import { ActivateAccountClient } from './activate-client';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Activate Partner Account — Odibrick',
  description: 'Set your password and activate your approved Odibrick Partner account.',
  robots: { index: false, follow: false, nocache: true },
};

export default function ActivatePage() {
  if (resolveWebAccessMode() === 'PARTNER_ONBOARDING' && !isPartnerPublicOnboardingEnabled()) {
    redirect('/login');
  }
  return <ActivateAccountClient />;
}
