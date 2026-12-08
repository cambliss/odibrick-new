import Link from 'next/link';
import { PartnerOnboardingNav } from './partner-onboarding-nav';
import { PartnerOnboardingFooter } from './partner-onboarding-footer';

const SEQUENCE_STEPS = [
  { num: '01', label: 'Mobile OTP', detail: 'Verify Indian (+91) mobile number' },
  { num: '02', label: 'Email OTP', detail: 'Verify business email address' },
  { num: '03', label: 'KYC Application', detail: 'Submit profile, RERA & documents' },
  { num: '04', label: 'KYC Review', detail: 'Internal KYC team verification' },
  { num: '05', label: 'Admin Activation', detail: 'Official activation link & password setup' },
  { num: '06', label: 'My Properties', detail: 'Access private partner workspace' },
];

export function PartnerProgrammeLanding() {
  return (
    <div className="min-h-screen bg-[#F7F5F0] font-brand-sans text-[#0E1F1A]">
      <PartnerOnboardingNav
        active="programme"
        applyHref="/agent/apply"
        applyLabel="Apply as Agent"
      />

      {/* Hero */}
      <section className="brickgrid bg-[#133D31] text-white">
        <div className="mx-auto max-w-[1200px] px-5 py-16 md:px-8 md:py-24">
          <div className="max-w-[820px]">
            <p className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#A9D0C6]">
              Odibrick Partner Programme · Governed Onboarding
            </p>
            <h1 className="mt-4 font-brand-serif text-[clamp(38px,5.2vw,64px)] font-semibold leading-[1.05] tracking-[-0.02em] text-white">
              Partner with Odibrick through{' '}
              <em className="font-normal italic text-[#A9D0C6]">verified onboarding.</em>
            </h1>
            <p className="mt-5 max-w-[660px] text-[17px] leading-[1.6] text-[#D7E4DE]">
              Dedicated onboarding for real estate Agents and Builders in Bengaluru and Bhubaneswar.
              Complete contact verification and KYC review to receive your official partner account
              activation for <strong className="font-semibold text-white">My Properties</strong>.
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

      {/* Two Pathways */}
      <section className="mx-auto max-w-[1200px] px-5 py-16 md:px-8 md:py-20">
        <p className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#176B60]">
          Choose your partner track
        </p>
        <h2 className="mt-2 font-brand-serif text-[clamp(28px,3.6vw,40px)] font-semibold leading-[1.14] text-[#0E1F1A]">
          Tailored KYC onboarding for Agents and Builders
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
                For individual real estate agents and brokerage agencies managing residential or
                commercial listings. Submit your agency profile, agent RERA status, and KYC
                documents for review.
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
                For property developers, promoters, and authorised signatories. Submit company
                registration, project names, project RERA status, and signatory documents for
                internal KYC verification.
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

      {/* Governed Sequence */}
      <section className="border-y border-[#DCE5E1] bg-white">
        <div className="mx-auto max-w-[1200px] px-5 py-16 md:px-8 md:py-20">
          <p className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#176B60]">
            Mandatory onboarding sequence
          </p>
          <h2 className="mt-2 font-brand-serif text-[clamp(26px,3.4vw,38px)] font-semibold leading-[1.15] text-[#0E1F1A]">
            Account activation follows KYC verification and approval
          </h2>
          <p className="mt-3 max-w-[680px] text-[15px] leading-relaxed text-[#465E57]">
            Neither OTP verification nor KYC submission alone creates an active account. Every
            partner follows the same auditable approval sequence before accessing My Properties.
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
