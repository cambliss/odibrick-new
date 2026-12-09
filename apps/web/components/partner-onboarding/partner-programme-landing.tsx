import Link from 'next/link';
import { PartnerOnboardingNav } from './partner-onboarding-nav';
import { PartnerOnboardingFooter } from './partner-onboarding-footer';

const PROGRAMME_BENEFITS = [
  {
    title: 'Free property listings',
    detail: 'Publish and organise your inventory on Odibrick with no listing fees.',
  },
  {
    title: 'Unlimited property inventory',
    detail: 'Create, save drafts, update, and archive as many listings as your business manages.',
  },
  {
    title: 'Rent, Sale & PG / Co-living',
    detail: 'Structured listing workflows tailored for residential, rental, and co-living stock.',
  },
  {
    title: 'Dedicated partner workspace',
    detail: 'Manage your listings and private property photographs from one My Properties dashboard.',
  },
  {
    title: 'Bengaluru & Bhubaneswar',
    detail: 'Focused partner onboarding for active agencies and developers in our operating markets.',
  },
];

const SEQUENCE_STEPS = [
  { num: '01', label: 'Mobile OTP', detail: 'Verify Indian (+91) mobile number' },
  { num: '02', label: 'Email OTP', detail: 'Verify business email address' },
  { num: '03', label: 'KYC Application', detail: 'Submit profile, RERA & documents' },
  { num: '04', label: 'KYC Review', detail: 'Internal KYC team verification' },
  { num: '05', label: 'Account Activation', detail: 'Official activation link & password setup' },
  { num: '06', label: 'My Properties', detail: 'Access your dedicated partner workspace' },
];

export function PartnerProgrammeLanding() {
  return (
    <div className="min-h-screen bg-[#F7F5F0] font-brand-sans text-[#0E1F1A]">
      <PartnerOnboardingNav
        active="programme"
        applyHref="/#choose-track"
        applyLabel="Apply Now"
      />

      {/* Hero */}
      <section className="brickgrid bg-[#133D31] text-white">
        <div className="mx-auto max-w-[1200px] px-5 py-16 md:px-8 md:py-24">
          <div className="max-w-[820px]">
            <p className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#A9D0C6]">
              Odibrick Partner Programme · Bengaluru &amp; Bhubaneswar
            </p>
            <h1 className="mt-4 font-brand-serif text-[clamp(38px,5.2vw,64px)] font-semibold leading-[1.06] tracking-[-0.02em] text-white">
              Your properties. Your business.
              <br />
              <em className="font-normal italic text-[#A9D0C6]">A better way forward.</em>
            </h1>
            <p className="mt-5 max-w-[660px] text-[17px] leading-[1.6] text-[#D7E4DE]">
              Join Odibrick&apos;s partner network for real estate agents and builders in Bengaluru
              and Bhubaneswar. Manage your property inventory through one dedicated platform.
            </p>
            <p className="mt-3 max-w-[660px] text-[14px] leading-relaxed text-[#B8D0C6]">
              Account access to <strong className="font-semibold text-white">My Properties</strong>{' '}
              follows KYC verification, approval, and official activation.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3.5">
              <Link
                href="/agent/apply"
                className="inline-flex min-h-[48px] items-center justify-center rounded-lg bg-[#F7F5F0] px-6 text-[15px] font-semibold text-[#133D31] transition-colors hover:bg-white"
              >
                Apply as Agent
              </Link>
              <Link
                href="/builder/apply"
                className="inline-flex min-h-[48px] items-center justify-center rounded-lg border border-white/40 bg-white/10 px-6 text-[15px] font-semibold text-white transition-colors hover:bg-white/20"
              >
                Apply as Builder
              </Link>
              <Link
                href="/login"
                className="inline-flex min-h-[48px] items-center justify-center rounded-lg border border-white/20 px-5 text-[14.5px] font-medium text-[#D7E4DE] transition-colors hover:bg-white/10 hover:text-white"
              >
                Existing Partner Login
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Approved Programme Benefits */}
      <section className="border-b border-[#DCE5E1] bg-white">
        <div className="mx-auto max-w-[1200px] px-5 py-12 md:px-8 md:py-16">
          <p className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#176B60]">
            Built for verified partners
          </p>
          <h2 className="mt-2 font-brand-serif text-[clamp(24px,3.2vw,34px)] font-semibold leading-[1.15] text-[#0E1F1A]">
            Everything you need to manage your property inventory
          </h2>

          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {PROGRAMME_BENEFITS.map((item) => (
              <div
                key={item.title}
                className="rounded-xl border border-[#DCE5E1] bg-[#F7F5F0] p-5"
              >
                <h3 className="font-brand-serif text-[17px] font-semibold text-[#0E1F1A]">
                  {item.title}
                </h3>
                <p className="mt-2 text-[13.5px] leading-relaxed text-[#465E57]">{item.detail}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Two Pathways */}
      <section id="choose-track" className="mx-auto max-w-[1200px] scroll-mt-20 px-5 py-16 md:px-8 md:py-20">
        <p className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#176B60]">
          Choose your partner track
        </p>
        <h2 className="mt-2 font-brand-serif text-[clamp(28px,3.6vw,40px)] font-semibold leading-[1.14] text-[#0E1F1A]">
          Tailored onboarding for Agents and Builders
        </h2>

        <div className="mt-10 grid gap-6 md:grid-cols-2">
          <article className="flex flex-col justify-between rounded-2xl border border-[#DCE5E1] bg-white p-8 shadow-sm">
            <div>
              <span className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#176B60]">
                Track 01 · Real Estate Agents &amp; Brokers
              </span>
              <h3 className="mt-2 font-brand-serif text-[28px] font-semibold text-[#0E1F1A]">
                Odibrick Agent Partner
              </h3>
              <p className="mt-3 text-[15px] leading-relaxed text-[#465E57]">
                For individual real estate agents and brokerage agencies managing Rent, Sale, or PG
                / Co-living listings. Submit your agency profile, agent RERA status, and KYC
                documents for verification.
              </p>
            </div>
            <div className="mt-7 flex flex-wrap items-center gap-3">
              <Link
                href="/agent/apply"
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#133D31] px-5 text-[14px] font-semibold text-white hover:bg-[#0B2A21]"
              >
                Apply as Agent
              </Link>
              <Link
                href="/agent"
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#C6D4CE] bg-[#F7F5F0] px-5 text-[14px] font-medium text-[#133D31] hover:bg-[#EAF1EE]"
              >
                View Agent Details →
              </Link>
            </div>
          </article>

          <article className="flex flex-col justify-between rounded-2xl border border-[#DCE5E1] bg-white p-8 shadow-sm">
            <div>
              <span className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#176B60]">
                Track 02 · Builders &amp; Developers
              </span>
              <h3 className="mt-2 font-brand-serif text-[28px] font-semibold text-[#0E1F1A]">
                Odibrick Builder Partner
              </h3>
              <p className="mt-3 text-[15px] leading-relaxed text-[#465E57]">
                For property developers, promoters, and authorised signatories managing project and
                unit inventory. Submit company registration, project names, project RERA status, and
                signatory documents for verification.
              </p>
            </div>
            <div className="mt-7 flex flex-wrap items-center gap-3">
              <Link
                href="/builder/apply"
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#133D31] px-5 text-[14px] font-semibold text-white hover:bg-[#0B2A21]"
              >
                Apply as Builder
              </Link>
              <Link
                href="/builder"
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#C6D4CE] bg-[#F7F5F0] px-5 text-[14px] font-medium text-[#133D31] hover:bg-[#EAF1EE]"
              >
                View Builder Details →
              </Link>
            </div>
          </article>
        </div>
      </section>

      {/* Onboarding Sequence */}
      <section className="border-y border-[#DCE5E1] bg-white">
        <div className="mx-auto max-w-[1200px] px-5 py-16 md:px-8 md:py-20">
          <p className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#176B60]">
            How partner onboarding works
          </p>
          <h2 className="mt-2 font-brand-serif text-[clamp(26px,3.4vw,38px)] font-semibold leading-[1.15] text-[#0E1F1A]">
            Account activation follows KYC approval
          </h2>
          <p className="mt-3 max-w-[680px] text-[15px] leading-relaxed text-[#465E57]">
            Verifying your contact details and submitting your application starts our review. Once
            our KYC team approves your documents, we send your official activation link to set your
            password and access My Properties.
          </p>

          <ol className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
            {SEQUENCE_STEPS.map((item) => (
              <li
                key={item.num}
                className="rounded-xl border border-[#DCE5E1] bg-[#F7F5F0] p-4"
              >
                <span className="font-brand-condensed text-[12px] font-semibold tracking-[0.14em] text-[#176B60]">
                  STEP {item.num}
                </span>
                <h3 className="mt-1.5 font-brand-serif text-[17px] font-semibold text-[#0E1F1A]">
                  {item.label}
                </h3>
                <p className="mt-1.5 text-[13px] leading-relaxed text-[#465E57]">{item.detail}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <PartnerOnboardingFooter />
    </div>
  );
}
