import Link from 'next/link';
import { PartnerOnboardingNav } from './partner-onboarding-nav';
import { PartnerOnboardingFooter } from './partner-onboarding-footer';

export type PartnerLandingRole = 'agent' | 'builder';

interface LandingCard {
  number: string;
  title: string;
  body: string;
}

interface LandingFaq {
  question: string;
  answer: string;
}

interface RoleLandingContent {
  eyebrow: string;
  headline: string;
  headlineAccent: string;
  subheadline: string;
  primaryCtaLabel: string;
  primaryCtaHref: string;
  alternateLabel: string;
  alternateHref: string;
  whyEyebrow: string;
  whyHeading: string;
  whyIntro: string;
  pillars: LandingCard[];
  stepsHeading: string;
  steps: Array<{ step: string; title: string; body: string }>;
  benefitsHeading: string;
  benefits: Array<{ title: string; body: string }>;
  faqs: LandingFaq[];
  ctaBandTitle: string;
  ctaBandBody: string;
}

const ROLE_CONTENT: Record<PartnerLandingRole, RoleLandingContent> = {
  agent: {
    eyebrow: 'Odibrick Partner Programme · Real Estate Agents & Brokers',
    headline: 'Your expertise. Your listings.',
    headlineAccent: 'Your next opportunity.',
    subheadline:
      'Manage your Rent, Sale, and PG / Co-living property inventory in one dedicated Agent workspace for Bengaluru and Bhubaneswar. Complete contact verification and KYC review to receive your official activation link.',
    primaryCtaLabel: 'Apply as Agent',
    primaryCtaHref: '/agent/apply',
    alternateLabel: 'Are you a Builder / Developer?',
    alternateHref: '/builder',
    whyEyebrow: 'Built for credible real estate professionals',
    whyHeading: 'A dedicated workspace designed around your agency inventory.',
    whyIntro:
      'Odibrick verifies every partner before activating portal access so your agency profile, RERA details, and property inventory stay clear, organised, and ready in My Properties.',
    pillars: [
      {
        number: '01',
        title: 'Unlimited free listings',
        body: 'Create, save drafts, resume, edit, and archive your Rent, Sale, and PG / Co-living property inventory with no listing fees.',
      },
      {
        number: '02',
        title: 'Dedicated Agent workspace',
        body: 'Keep your listings and high-resolution photographs organised inside My Properties with fast, reliable management tools.',
      },
      {
        number: '03',
        title: 'Verified partner network',
        body: 'Mobile and email verification alongside identity and applicable RERA checks ensure every partner on the platform is genuine.',
      },
    ],
    stepsHeading: 'From application to activated Agent portal',
    steps: [
      {
        step: 'Step 01',
        title: 'Verify mobile & email',
        body: 'Complete Indian mobile (+91) OTP verification and business email OTP verification before submitting your application.',
      },
      {
        step: 'Step 02',
        title: 'Submit Agent KYC',
        body: 'Provide your personal, agency, operating city, RERA registration status, and supporting documents in the six-step form.',
      },
      {
        step: 'Step 03',
        title: 'Internal KYC review',
        body: 'Odibrick’s KYC team reviews your submitted identity, address, business, and regulatory records and may request clarifications.',
      },
      {
        step: 'Step 04',
        title: 'Admin approval & activation',
        body: 'After KYC approval, an authorised administrator provisions your Agent account and sends an official single-use activation link.',
      },
      {
        step: 'Step 05',
        title: 'Set password & access My Properties',
        body: 'Set your password via the activation link and sign in to create, edit, upload photographs for, and manage your private listings.',
      },
    ],
    benefitsHeading: 'What activated Odibrick Agents receive today',
    benefits: [
      {
        title: 'Dedicated Partner Portal',
        body: 'Sign in with secure session controls to create, save as draft, resume, edit, and archive your private property listings.',
      },
      {
        title: 'Private Photograph Management',
        body: 'Upload property photographs up to 4 MB with automatic browser compression, cover image selection, reordering, and private storage.',
      },
      {
        title: 'Audited Onboarding Record',
        body: 'Your KYC approval, partner role assignment, and portal grant are recorded under Odibrick’s governance framework.',
      },
      {
        title: 'Pre-Launch Readiness',
        body: 'Prepare and organise your Bengaluru and Bhubaneswar inventory privately ahead of future platform phases.',
      },
    ],
    faqs: [
      {
        question: 'Does submitting the application immediately create my Agent account?',
        answer:
          'No. Submitting the six-step KYC application starts internal verification only. Account provisioning and an official activation email follow KYC team approval and authorised administrator sign-off.',
      },
      {
        question: 'What documents are needed for an Agent application?',
        answer:
          'Identity proof and address proof are required, along with applicable PAN, GST certificate, business registration, agent RERA certificate (if registered), and authorisation letters where relevant.',
      },
      {
        question: 'Which cities are currently supported for onboarding?',
        answer:
          'Partner onboarding currently supports listings in Bengaluru and Bhubaneswar, across Rent, Sale, and PG / Co-living categories.',
      },
      {
        question: 'I already have an activated Odibrick Agent account. Where do I sign in?',
        answer:
          'Use the Partner Login button in the top navigation bar (or visit /login) to sign in directly to My Properties.',
      },
    ],
    ctaBandTitle: 'Ready to apply as an Odibrick Agent?',
    ctaBandBody:
      'Review the six-step KYC requirements and prepare your identity, agency, and RERA details. Account activation follows KYC approval.',
  },
  builder: {
    eyebrow: 'Odibrick Partner Programme · Builders & Developers',
    headline: 'Your developments deserve',
    headlineAccent: 'a better platform.',
    subheadline:
      'Organise your project and unit inventory across Bengaluru and Bhubaneswar in one dedicated Builder workspace. Complete contact verification, company and project RERA KYC, and receive official account activation upon approval.',
    primaryCtaLabel: 'Apply as Builder',
    primaryCtaHref: '/builder/apply',
    alternateLabel: 'Are you an Agent / Broker?',
    alternateHref: '/agent',
    whyEyebrow: 'Built for developers & promoters',
    whyHeading: 'Structured inventory management for verified development companies.',
    whyIntro:
      'Odibrick verifies company registration, authorised signatory details, and applicable project RERA information before activating your Builder workspace in My Properties.',
    pillars: [
      {
        number: '01',
        title: 'Project & unit inventory',
        body: 'Create, save drafts, update, and manage unlimited property listings across Rent, Sale, and PG / Co-living categories.',
      },
      {
        number: '02',
        title: 'Project RERA documentation',
        body: 'Capture company constitution, project names, project RERA registration status, issuing state, and certificates cleanly during onboarding.',
      },
      {
        number: '03',
        title: 'Dedicated Builder workspace',
        body: 'Once approved and activated, manage your listings and private project photographs from one secure My Properties dashboard.',
      },
    ],
    stepsHeading: 'From application to activated Builder portal',
    steps: [
      {
        step: 'Step 01',
        title: 'Verify mobile & email',
        body: 'Complete Indian mobile (+91) OTP verification and company email OTP verification for the authorised representative.',
      },
      {
        step: 'Step 02',
        title: 'Submit Builder KYC',
        body: 'Provide company constitution, CIN/LLPIN/GST details, project names, project RERA status, and supporting documents.',
      },
      {
        step: 'Step 03',
        title: 'Internal KYC review',
        body: 'Odibrick’s KYC team reviews company papers, signatory authority, and RERA details before issuing an approval decision.',
      },
      {
        step: 'Step 04',
        title: 'Admin approval & activation',
        body: 'Once KYC is approved, an authorised administrator provisions your Builder account and sends a single-use activation link.',
      },
      {
        step: 'Step 05',
        title: 'Set password & access My Properties',
        body: 'Complete password setup and sign in to create, edit, upload photographs for, and manage your private listings.',
      },
    ],
    benefitsHeading: 'What activated Odibrick Builders receive today',
    benefits: [
      {
        title: 'Dedicated Builder Portal',
        body: 'Create, save drafts, resume, update, and archive private property listings in a governed partner workspace.',
      },
      {
        title: 'Private Media Vault',
        body: 'Upload high-resolution project and unit photographs (up to 4 MB with automatic compression) stored privately.',
      },
      {
        title: 'Clear Regulatory Records',
        body: 'Company constitution, signatory authority, and project RERA status are structured cleanly during onboarding.',
      },
      {
        title: 'Pre-Launch Readiness',
        body: 'Organise Bengaluru and Bhubaneswar inventory privately while Odibrick prepares subsequent platform phases.',
      },
    ],
    faqs: [
      {
        question: 'Does applying automatically activate a Builder account or publish projects?',
        answer:
          'No. Every Builder application undergoes internal KYC and regulatory review. Account activation occurs only after KYC approval and authorised administrator provisioning, and listings remain private during pre-launch.',
      },
      {
        question: 'What regulatory information should Builders prepare?',
        answer:
          'Prepare your company constitution, CIN/LLPIN/firm registration number (if applicable), GSTIN, project name(s), project RERA registration status and certificate (if registered), and promoter/signatory authorisation details.',
      },
      {
        question: 'Which operating cities are supported right now?',
        answer:
          'Builder onboarding currently supports listings in Bengaluru and Bhubaneswar across Rent, Sale, and PG / Co-living categories.',
      },
      {
        question: 'We already have an activated Builder account. How do we sign in?',
        answer:
          'Select Partner Login in the navigation bar (or go to /login) to access My Properties directly.',
      },
    ],
    ctaBandTitle: 'Ready to apply as an Odibrick Builder?',
    ctaBandBody:
      'Review the six-step Builder KYC checklist and prepare your company, signatory, and project RERA details. Account activation follows KYC approval.',
  },
};

export function PartnerLandingView({ role }: { role: PartnerLandingRole }) {
  const content = ROLE_CONTENT[role];

  return (
    <div className="min-h-screen bg-[#F7F5F0] font-brand-sans text-[#0E1F1A]">
      <PartnerOnboardingNav
        active={role}
        applyHref={content.primaryCtaHref}
        applyLabel={content.primaryCtaLabel}
      />

      {/* Hero */}
      <section className="brickgrid bg-[#133D31] text-white">
        <div className="mx-auto max-w-[1200px] px-5 py-16 md:px-8 md:py-24">
          <div className="max-w-[780px]">
            <p className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#A9D0C6]">
              {content.eyebrow}
            </p>
            <h1 className="mt-4 font-brand-serif text-[clamp(36px,5vw,60px)] font-semibold leading-[1.06] tracking-[-0.02em] text-white">
              {content.headline}{' '}
              <em className="font-normal italic text-[#A9D0C6]">{content.headlineAccent}</em>
            </h1>
            <p className="mt-5 max-w-[650px] text-[17px] leading-[1.6] text-[#D7E4DE]">
              {content.subheadline}
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3.5">
              <Link
                href={content.primaryCtaHref}
                className="inline-flex min-h-[48px] items-center justify-center rounded-lg bg-[#F7F5F0] px-6 text-[15px] font-semibold text-[#133D31] transition-colors hover:bg-white"
              >
                {content.primaryCtaLabel}
              </Link>
              <Link
                href="/login"
                className="inline-flex min-h-[48px] items-center justify-center rounded-lg border border-white/30 bg-white/10 px-6 text-[15px] font-medium text-white transition-colors hover:bg-white/15"
              >
                Existing Partner Login
              </Link>
              <Link
                href={content.alternateHref}
                className="px-2 py-2 text-[14px] font-medium text-[#A9D0C6] underline-offset-4 hover:text-white hover:underline"
              >
                {content.alternateLabel} →
              </Link>
            </div>

            <div className="mt-8 rounded-xl border border-white/15 bg-black/15 px-4 py-3 text-[13px] leading-relaxed text-[#D7E4DE]">
              <strong className="font-semibold text-white">Governed activation:</strong> Submitting
              a partner application does not immediately create an account. Access to{' '}
              <span className="font-medium text-white">My Properties</span> is granted only after
              mobile &amp; email OTP verification, internal KYC approval, and administrator
              activation.
            </div>
          </div>
        </div>
      </section>

      {/* Why Join */}
      <section id="why" className="mx-auto max-w-[1200px] px-5 py-16 md:px-8 md:py-20">
        <div className="max-w-[700px]">
          <p className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#176B60]">
            {content.whyEyebrow}
          </p>
          <h2 className="mt-2 font-brand-serif text-[clamp(28px,3.6vw,40px)] font-semibold leading-[1.14] text-[#0E1F1A]">
            {content.whyHeading}
          </h2>
          <p className="mt-3 text-[16px] leading-relaxed text-[#465E57]">{content.whyIntro}</p>
        </div>

        <div className="mt-10 grid gap-6 md:grid-cols-3">
          {content.pillars.map((item) => (
            <article
              key={item.number}
              className="rounded-2xl border border-[#DCE5E1] bg-white p-6 shadow-sm"
            >
              <span className="font-brand-condensed text-[13px] font-semibold tracking-[0.14em] text-[#176B60]">
                {item.number}
              </span>
              <h3 className="mt-2 font-brand-serif text-[21px] font-semibold text-[#0E1F1A]">
                {item.title}
              </h3>
              <p className="mt-2.5 text-[14.5px] leading-relaxed text-[#465E57]">{item.body}</p>
            </article>
          ))}
        </div>
      </section>

      {/* How It Works */}
      <section id="how" className="border-y border-[#DCE5E1] bg-white">
        <div className="mx-auto max-w-[1200px] px-5 py-16 md:px-8 md:py-20">
          <p className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#176B60]">
            How onboarding works
          </p>
          <h2 className="mt-2 font-brand-serif text-[clamp(28px,3.6vw,40px)] font-semibold leading-[1.14] text-[#0E1F1A]">
            {content.stepsHeading}
          </h2>

          <ol className="mt-10 grid gap-5 md:grid-cols-5">
            {content.steps.map((s) => (
              <li
                key={s.step}
                className="flex flex-col rounded-2xl border border-[#DCE5E1] bg-[#F7F5F0] p-5"
              >
                <span className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.14em] text-[#176B60]">
                  {s.step}
                </span>
                <h3 className="mt-2 font-brand-serif text-[18px] font-semibold leading-snug text-[#0E1F1A]">
                  {s.title}
                </h3>
                <p className="mt-2 text-[13.5px] leading-relaxed text-[#465E57]">{s.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Benefits */}
      <section id="benefits" className="mx-auto max-w-[1200px] px-5 py-16 md:px-8 md:py-20">
        <p className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#176B60]">
          Portal capabilities
        </p>
        <h2 className="mt-2 font-brand-serif text-[clamp(28px,3.6vw,40px)] font-semibold leading-[1.14] text-[#0E1F1A]">
          {content.benefitsHeading}
        </h2>

        <div className="mt-10 grid gap-6 md:grid-cols-2">
          {content.benefits.map((b) => (
            <div
              key={b.title}
              className="rounded-2xl border border-[#DCE5E1] bg-white p-6 shadow-sm"
            >
              <h3 className="font-brand-serif text-[20px] font-semibold text-[#0E1F1A]">
                {b.title}
              </h3>
              <p className="mt-2 text-[14.5px] leading-relaxed text-[#465E57]">{b.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* FAQs */}
      <section id="faq" className="border-t border-[#DCE5E1] bg-white">
        <div className="mx-auto max-w-[1200px] px-5 py-16 md:px-8 md:py-20">
          <p className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#176B60]">
            Frequently asked questions
          </p>
          <h2 className="mt-2 font-brand-serif text-[clamp(28px,3.6vw,38px)] font-semibold leading-[1.14] text-[#0E1F1A]">
            Onboarding &amp; KYC questions
          </h2>

          <div className="mt-8 divide-y divide-[#DCE5E1] rounded-2xl border border-[#DCE5E1] bg-[#F7F5F0]">
            {content.faqs.map((faq) => (
              <details key={faq.question} className="group px-6 py-5">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-brand-serif text-[18px] font-semibold text-[#0E1F1A]">
                  <span>{faq.question}</span>
                  <span
                    className="text-[20px] font-normal text-[#176B60] transition-transform group-open:rotate-45"
                    aria-hidden="true"
                  >
                    +
                  </span>
                </summary>
                <p className="mt-3 text-[14.5px] leading-relaxed text-[#465E57]">{faq.answer}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* CTA Band */}
      <section className="mx-auto max-w-[1200px] px-5 py-14 md:px-8 md:py-16">
        <div className="rounded-2xl border border-[#C6D4CE] bg-[#EAF2EE] p-8 md:flex md:items-center md:justify-between md:gap-8 md:p-10">
          <div className="max-w-[620px]">
            <h2 className="font-brand-serif text-[28px] font-semibold leading-tight text-[#0E1F1A]">
              {content.ctaBandTitle}
            </h2>
            <p className="mt-2 text-[15px] leading-relaxed text-[#39524A]">{content.ctaBandBody}</p>
          </div>
          <div className="mt-6 flex flex-wrap gap-3 md:mt-0 md:flex-nowrap">
            <Link
              href={content.primaryCtaHref}
              className="inline-flex min-h-[46px] items-center justify-center rounded-lg bg-[#133D31] px-6 text-[14.5px] font-semibold text-white transition-colors hover:bg-[#0B2A21]"
            >
              {content.primaryCtaLabel}
            </Link>
            <Link
              href="/login"
              className="inline-flex min-h-[46px] items-center justify-center rounded-lg border border-[#B8CAC2] bg-white px-5 text-[14.5px] font-medium text-[#133D31] transition-colors hover:bg-[#F7F5F0]"
            >
              Partner Login
            </Link>
          </div>
        </div>
      </section>

      <PartnerOnboardingFooter />
    </div>
  );
}
