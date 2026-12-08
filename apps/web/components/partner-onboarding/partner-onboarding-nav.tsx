'use client';

import { useState } from 'react';
import Link from 'next/link';

export type PartnerNavActive = 'programme' | 'agent' | 'builder' | 'apply';

interface PartnerOnboardingNavProps {
  active: PartnerNavActive;
  applyHref?: string;
  applyLabel?: string;
}

export function PartnerOnboardingNav({
  active,
  applyHref = '/agent/apply',
  applyLabel = 'Apply as Agent',
}: PartnerOnboardingNavProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  const linkClass = (isActive: boolean) =>
    `text-[14px] font-medium transition-colors ${
      isActive
        ? 'text-[#133D31] underline decoration-[#133D31] decoration-2 underline-offset-8'
        : 'text-[#39524A] hover:text-[#133D31]'
    }`;

  return (
    <header className="sticky top-0 z-40 border-b border-[#DCE5E1] bg-[#F7F5F0]/95 backdrop-blur">
      <div className="mx-auto flex max-w-[1200px] items-center justify-between gap-4 px-5 py-3.5 md:px-8">
        <Link
          href="/"
          className="flex items-center gap-2.5 text-[#0E1F1A] no-underline hover:opacity-90"
          aria-label="Odibrick Partner Programme Home"
        >
          <img
            src="/brand/odibrick-monogram.png"
            alt="Odibrick"
            width={34}
            height={34}
            className="h-8 w-8 rounded-md object-contain"
          />
          <div className="leading-none">
            <span className="font-brand-serif text-[21px] font-semibold tracking-[-0.02em] text-[#0E1F1A]">
              Odibrick
            </span>
            <span className="block font-brand-condensed text-[10px] font-semibold uppercase tracking-[0.16em] text-[#4C665E]">
              Partner Programme
            </span>
          </div>
        </Link>

        <nav className="hidden items-center gap-7 md:flex" aria-label="Partner onboarding navigation">
          <Link href="/" className={linkClass(active === 'programme')}>
            Programme
          </Link>
          <Link href="/agent" className={linkClass(active === 'agent')}>
            For Agents
          </Link>
          <Link href="/builder" className={linkClass(active === 'builder')}>
            For Builders
          </Link>
        </nav>

        <div className="hidden items-center gap-3 md:flex">
          <Link
            href="/login"
            className="inline-flex min-h-[40px] items-center justify-center rounded-lg border border-[#C6D4CE] bg-white px-4 text-[14px] font-medium text-[#133D31] transition-colors hover:bg-[#EAF1EE]"
          >
            Partner Login
          </Link>
          <Link
            href={applyHref}
            className="inline-flex min-h-[40px] items-center justify-center rounded-lg bg-[#133D31] px-4 text-[14px] font-medium text-white transition-colors hover:bg-[#0B2A21]"
          >
            {applyLabel}
          </Link>
        </div>

        <button
          type="button"
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#C6D4CE] bg-white text-[#133D31] md:hidden"
          aria-expanded={menuOpen}
          aria-controls="partner-mobile-nav"
          aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
          onClick={() => setMenuOpen((prev) => !prev)}
        >
          <span className="sr-only">Menu</span>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            className="h-5 w-5"
            aria-hidden="true"
          >
            {menuOpen ? (
              <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
            ) : (
              <path d="M4 7h16M4 12h16M4 17h16" strokeLinecap="round" />
            )}
          </svg>
        </button>
      </div>

      {menuOpen && (
        <div
          id="partner-mobile-nav"
          className="border-t border-[#DCE5E1] bg-[#F7F5F0] px-5 pb-5 pt-3 md:hidden"
        >
          <nav className="flex flex-col gap-3" aria-label="Mobile partner navigation">
            <Link
              href="/"
              onClick={() => setMenuOpen(false)}
              className="rounded-md px-2 py-1.5 text-[15px] font-medium text-[#0E1F1A] hover:bg-[#EAF1EE]"
            >
              Partner Programme
            </Link>
            <Link
              href="/agent"
              onClick={() => setMenuOpen(false)}
              className="rounded-md px-2 py-1.5 text-[15px] font-medium text-[#0E1F1A] hover:bg-[#EAF1EE]"
            >
              For Agents
            </Link>
            <Link
              href="/builder"
              onClick={() => setMenuOpen(false)}
              className="rounded-md px-2 py-1.5 text-[15px] font-medium text-[#0E1F1A] hover:bg-[#EAF1EE]"
            >
              For Builders
            </Link>
            <div className="mt-2 flex flex-col gap-2.5 border-t border-[#DCE5E1] pt-3">
              <Link
                href={applyHref}
                onClick={() => setMenuOpen(false)}
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#133D31] px-4 text-[14px] font-medium text-white"
              >
                {applyLabel}
              </Link>
              <Link
                href="/login"
                onClick={() => setMenuOpen(false)}
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#C6D4CE] bg-white px-4 text-[14px] font-medium text-[#133D31]"
              >
                Partner Login
              </Link>
            </div>
          </nav>
        </div>
      )}
    </header>
  );
}
