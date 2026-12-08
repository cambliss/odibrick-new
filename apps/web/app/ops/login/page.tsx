import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isPartnerOpsStaffSurfaceEnabled } from '@/lib/access-mode';
import { OpsLoginClient } from './ops-login-client';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Staff Sign In — Odibrick Partner Operations',
  robots: { index: false, follow: false, nocache: true },
};

export default function OpsLoginPage() {
  if (!isPartnerOpsStaffSurfaceEnabled()) {
    notFound();
  }
  return <OpsLoginClient />;
}
