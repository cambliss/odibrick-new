import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isPartnerOpsStaffSurfaceEnabled } from '@/lib/access-mode';
import { OpsApplicationDetailClient } from './ops-detail-client';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Partner Application Dossier — Partner Operations',
  robots: { index: false, follow: false, nocache: true },
};

export default async function OpsApplicationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!isPartnerOpsStaffSurfaceEnabled()) {
    notFound();
  }
  const { id } = await params;
  const numId = Number(id);
  if (!Number.isSafeInteger(numId) || numId <= 0) {
    notFound();
  }
  return <OpsApplicationDetailClient applicationId={numId} />;
}
