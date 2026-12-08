import Link from 'next/link';

export function PartnerOnboardingFooter() {
  return (
    <footer className="brickgrid bg-[#133D31] font-brand-sans text-[#D7E4DE]">
      <div className="mx-auto max-w-[1200px] px-5 py-12 md:px-8 md:py-16">
        <div className="grid gap-10 md:grid-cols-[1.3fr_1fr_1fr]">
          <div>
            <img
              src="/brand/odibrick-logo-white.png"
              alt="Odibrick"
              className="h-8 w-auto object-contain"
            />
            <p className="mt-4 max-w-[420px] text-[14px] leading-relaxed text-[#BFD3CA]">
              Governed partner onboarding for real estate agents and builders. Account activation
              follows mobile and email OTP verification, internal KYC review, and authorised
              administrator approval.
            </p>
          </div>

          <div>
            <p className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#A9D0C6]">
              Partner Pathways
            </p>
            <ul className="mt-3 space-y-2.5 text-[14px]">
              <li>
                <Link href="/" className="text-[#E6EFEA] hover:text-white hover:underline">
                  Partner Programme Overview
                </Link>
              </li>
              <li>
                <Link href="/agent" className="text-[#E6EFEA] hover:text-white hover:underline">
                  For Real Estate Agents
                </Link>
              </li>
              <li>
                <Link href="/builder" className="text-[#E6EFEA] hover:text-white hover:underline">
                  For Builders &amp; Developers
                </Link>
              </li>
              <li>
                <Link href="/agent/apply" className="text-[#E6EFEA] hover:text-white hover:underline">
                  Apply as Agent
                </Link>
              </li>
              <li>
                <Link href="/builder/apply" className="text-[#E6EFEA] hover:text-white hover:underline">
                  Apply as Builder
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <p className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#A9D0C6]">
              Existing Partners
            </p>
            <ul className="mt-3 space-y-2.5 text-[14px]">
              <li>
                <Link href="/login" className="text-[#E6EFEA] hover:text-white hover:underline">
                  Partner Login (My Properties)
                </Link>
              </li>
            </ul>
            <p className="mt-5 text-[12px] leading-relaxed text-[#A7BFB5]">
              Only approved and activated partners may access My Properties. Submitting an
              application does not automatically create an account or approve a listing.
            </p>
          </div>
        </div>

        <div className="mt-10 border-t border-white/15 pt-6 text-[12px] text-[#A7BFB5] md:flex md:items-center md:justify-between">
          <p>
            Cambliss Private Limited · Survey No - 75/2 Balapur (V), Balapur (M), Hyderabad,
            Telangana 500005
          </p>
          <p className="mt-2 md:mt-0">© {new Date().getFullYear()} Odibrick. All rights reserved.</p>
        </div>
      </div>
    </footer>
  );
}
