import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isPartnerOpsStaffSurfaceEnabled } from '@/lib/access-mode';
import { OpsPartnerApplicationsClient } from './ops-applications-client';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Partner Operations — KYC & Activation Queue',
  robots: { index: false, follow: false, nocache: true },
};

export default function OpsPartnerApplicationsPage() {
  if (!isPartnerOpsStaffSurfaceEnabled()) {
    notFound();
  }
  return <OpsPartnerApplicationsClient />;
}
