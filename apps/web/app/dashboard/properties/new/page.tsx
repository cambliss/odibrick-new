import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { ApiError, serverApi } from '@/lib/api';
import { resolveWebAccessMode } from '@/lib/access-mode';
import { PARTNER_LOGIN, isPartnerSessionAuthorized } from '@/lib/partner-routes';
import {
  evaluateDraftResumeStatus,
  mapPropertyToWizardDraft,
  type WizardDraft,
} from '@/lib/listing-wizard-helpers';
import { ListingWizard } from './listing-wizard';

export const metadata: Metadata = { title: 'Add a property', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

async function loadResumedDraft(rawId?: string): Promise<{
  propertyId?: number;
  initial?: WizardDraft;
  initialStep?: number;
}> {
  if (!rawId) return {};
  const trimmed = rawId.trim();
  if (!/^\d+$/.test(trimmed)) {
    notFound();
  }
  const propertyId = Number(trimmed);
  if (!Number.isSafeInteger(propertyId) || propertyId <= 0) {
    notFound();
  }

  let property: Record<string, any> | null = null;
  try {
    // Authorized own-property endpoint; backend enforces ownership (403/404 for cross-partner IDs).
    property = await serverApi<Record<string, any>>(`/properties/mine/${propertyId}`);
  } catch (err) {
    if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
      notFound();
    }
    throw err;
  }

  if (!property) notFound();

  const decision = evaluateDraftResumeStatus(String(property.status ?? ''));
  if (decision === 'REDIRECT_EDIT') {
    redirect(`/dashboard/properties/${propertyId}/edit`);
  }
  if (decision === 'INELIGIBLE') {
    notFound();
  }

  const { draft, initialStep } = mapPropertyToWizardDraft(property);
  return { propertyId: property.id, initial: draft, initialStep };
}

export default async function NewPropertyPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string }>;
}) {
  const sp = await searchParams;

  // Restricted partner portal (Phase 8C/8D.1): capability comes from trusted backend /auth/me.
  if (resolveWebAccessMode() === 'PARTNER_ONBOARDING') {
    const me = await serverApi<{
      partnerOnboarding?: { accessMode?: string; authorized?: boolean; directPrivateListing?: boolean };
    }>('/auth/me');
    if (!isPartnerSessionAuthorized(me)) redirect(PARTNER_LOGIN);

    const resumed = await loadResumedDraft(sp.id);

    return (
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-3xl font-semibold">
            {resumed.propertyId ? 'Resume draft' : 'Add a property'}
          </h1>
          <p className="mt-1 max-w-2xl text-[15px] text-muted">
            Ten short steps. Your draft is saved as you go. When you are done, list the property and it
            is added to Odibrick&apos;s private inventory.
          </p>
        </div>

        <ListingWizard
          directPrivateListing
          propertyId={resumed.propertyId}
          initial={resumed.initial}
          initialStep={resumed.initialStep}
        />
      </div>
    );
  }

  // Listing requires a verified identity for regular providers (OWNER, AGENT, BUILDER).
  // Platform management (SUPER_ADMIN, ADMIN) creates and manages listings under platform authority.
  // Phase 8B: Administrator-authorized AGENT/BUILDER partners operating in PARTNER_ONBOARDING mode
  // receive a narrowly scoped backend-evaluated KYC exception for private inventory listing only.
  const profile = await serverApi<{
    kyc?: { status: string } | null;
    roles?: string[];
    partnerOnboarding?: {
      accessMode?: 'FULL' | 'PARTNER_ONBOARDING';
      authorized?: boolean;
      canBypassKycForListing?: boolean;
      directPrivateListing?: boolean;
    };
  }>('/me/profile');
  const isManagement = profile.roles?.some((r: string) => ['SUPER_ADMIN', 'ADMIN'].includes(r));
  const partnerOnboardingKycExempt = profile.partnerOnboarding?.canBypassKycForListing === true;
  if (!isManagement && profile.kyc?.status !== 'VERIFIED' && !partnerOnboardingKycExempt) {
    redirect('/dashboard/kyc?reason=listing');
  }

  const resumed = await loadResumedDraft(sp.id);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold">
          {resumed.propertyId ? 'Resume draft' : 'Add a property'}
        </h1>
        <p className="mt-1 max-w-2xl text-[15px] text-muted">
          {profile.partnerOnboarding?.directPrivateListing
            ? 'Save your property directly into Odibrick private inventory. Listings remain private and unverified until commercial launch.'
            : 'Ten short steps. Your draft is saved as you go, and nothing is visible to renters until you submit it and our team verifies it.'}
        </p>
      </div>

      <ListingWizard
        propertyId={resumed.propertyId}
        initial={resumed.initial}
        initialStep={resumed.initialStep}
      />
    </div>
  );
}
