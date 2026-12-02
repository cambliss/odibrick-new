import Link from 'next/link';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { serverApiOrNull } from '@/lib/api';
import { resolveWebAccessMode } from '@/lib/access-mode';
import {
  PARTNER_HOME,
  PARTNER_LOGIN,
  PARTNER_PATH_HEADER,
  isPartnerAllowedPath,
  isPartnerSessionAuthorized,
} from '@/lib/partner-routes';
import { DashboardNav } from './dashboard-nav';
import { PartnerNav } from './partner-nav';
import { SignOutButton } from './sign-out-button';

type Me = {
  id: number;
  fullName: string;
  email: string;
  emailVerified?: boolean;
  phoneVerified?: boolean;
  contactVerified?: boolean;
  partnerOnboarding?: {
    accessMode?: string;
    authorized?: boolean;
    directPrivateListing?: boolean;
    canBypassContactOtpForListing?: boolean;
  };
  roles: string[];
  permissions: string[];
};

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const me = await serverApiOrNull<Me>('/auth/me');

  if (resolveWebAccessMode() === 'PARTNER_ONBOARDING') {
    // Restricted partner portal: the API (not the cookie) decides. Anything that is not a live,
    // authorized partner session goes to the sign-in page; /login never redirects back here
    // without a verified session, so there is no redirect loop.
    if (!me || !isPartnerSessionAuthorized(me)) redirect(PARTNER_LOGIN);
    const requestedPath = (await headers()).get(PARTNER_PATH_HEADER);
    if (requestedPath && !isPartnerAllowedPath(requestedPath)) redirect(PARTNER_HOME);

    return (
      <div className="min-h-screen bg-paper">
        <header className="border-b border-line bg-white">
          <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-3 px-5 py-3">
            <Link href={PARTNER_HOME} className="font-display text-[20px] font-semibold">
              Odibrick
            </Link>
            <div className="flex items-center gap-3">
              <span className="max-w-[40vw] truncate text-[14px]" title={me.email}>
                {me.fullName}
              </span>
              <SignOutButton redirectTo={PARTNER_LOGIN} />
            </div>
          </div>
        </header>
        <div className="mx-auto grid max-w-[1280px] gap-6 px-5 py-6 lg:grid-cols-[220px_1fr]">
          <PartnerNav />
          <main className="min-w-0">{children}</main>
        </div>
      </div>
    );
  }

  if (!me) redirect('/login?next=/dashboard');

  const partnerContactOtpExempt = me.partnerOnboarding?.canBypassContactOtpForListing === true;
  const needsContactVerification =
    !partnerContactOtpExempt &&
    (me.contactVerified === false || me.emailVerified === false || me.phoneVerified === false);

  return (
    <div className="min-h-screen bg-paper">
      {needsContactVerification ? (
        <div className="border-b border-ochre/40 bg-ochre-soft px-5 py-2.5 text-[14px]">
          <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-2">
            <span>
              <strong>Contact verification pending:</strong> Confirm both your email address and mobile
              number via OTP to unlock enquiries, visits, listings, and KYC submission.
            </span>
            <Link href="/verify-contact" className="font-medium text-seal underline underline-offset-2">
              Verify email &amp; mobile →
            </Link>
          </div>
        </div>
      ) : null}
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-4 px-5 py-3">
          <div className="flex items-baseline gap-3">
            <Link href="/" className="font-display text-[20px] font-semibold">
              Odibrick
            </Link>
            <span className="hidden font-mono text-[10px] uppercase tracking-[0.2em] text-muted sm:inline">
              {me.roles.map((r) => r.replace(/_/g, ' ').toLowerCase()).join(' · ')}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <Link href="/properties" className="text-[14px] text-muted hover:text-ink">
              Browse homes
            </Link>
            <span className="hidden text-[14px] sm:inline">{me.fullName}</span>
            <SignOutButton />
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-[1280px] gap-6 px-5 py-6 lg:grid-cols-[220px_1fr]">
        <DashboardNav roles={me.roles} permissions={me.permissions} />
        <main className="min-w-0">{children}</main>
      </div>
    </div>
  );
}
