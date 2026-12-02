import type { Metadata } from 'next';
import Link from 'next/link';
import { serverApi } from '@/lib/api';
import { resolveWebAccessMode } from '@/lib/access-mode';
import {
  FULL_STATUS_TABS,
  PARTNER_LISTED_NOTICE,
  PARTNER_LISTED_NOTICE_DETAIL,
  PARTNER_STATUS_TABS,
} from '@/lib/partner-routes';
import { Button } from '@/components/ui';
import { Listing, PropertiesListClient } from './properties-list-client';

export const metadata: Metadata = { title: 'My properties', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

export default async function MyPropertiesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; notice?: string }>;
}) {
  const sp = await searchParams;
  const partnerMode = resolveWebAccessMode() === 'PARTNER_ONBOARDING';
  const tabs = partnerMode ? PARTNER_STATUS_TABS : FULL_STATUS_TABS;

  const result = await serverApi<{ data: Listing[]; meta: { total: number } }>('/properties/mine', {
    query: { status: sp.status, perPage: 50 },
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-semibold">My properties</h1>
          <p className="mt-1 text-[15px] text-muted">
            {partnerMode
              ? 'Add and manage your private property inventory. Listings are free and unlimited, and remain private during the pre-launch phase.'
              : 'Listing is free and unlimited. You are charged only when a tenancy starts, or if you buy a marketing package.'}
          </p>
        </div>
        <Button href="/dashboard/properties/new">Add a property</Button>
      </div>

      {partnerMode && sp.notice === 'listed' ? (
        <div
          role="status"
          className="rounded-card border border-seal/30 bg-seal-soft px-4 py-3 text-[14px] text-seal-deep"
        >
          <p className="font-medium">{PARTNER_LISTED_NOTICE}</p>
          <p className="mt-0.5 text-[13px] text-seal-deep/85">{PARTNER_LISTED_NOTICE_DETAIL}</p>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-1.5">
        {tabs.map(([value, label]) => {
          const active = (sp.status ?? '') === value;
          return (
            <Link
              key={label}
              href={value ? `/dashboard/properties?status=${value}` : '/dashboard/properties'}
              className={`rounded-pill border px-3 py-1.5 font-mono text-[11px] uppercase tracking-wider ${
                active ? 'border-seal bg-seal text-white' : 'border-line bg-white text-muted hover:border-seal'
              }`}
            >
              {label}
            </Link>
          );
        })}
      </div>

      <PropertiesListClient initialListings={result.data || []} partnerMode={partnerMode} />
    </div>
  );
}
