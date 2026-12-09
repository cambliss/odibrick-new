import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isPartnerOpsStaffSurfaceEnabled } from '@/lib/access-mode';
import { OpsSecurityClient } from './ops-security-client';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Staff Security & MFA — Odibrick Partner Operations',
  robots: { index: false, follow: false, nocache: true },
};

export default function OpsSecurityPage() {
  if (!isPartnerOpsStaffSurfaceEnabled()) {
    notFound();
  }
  return <OpsSecurityClient />;
}
