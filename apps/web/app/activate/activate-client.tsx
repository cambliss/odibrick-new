'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { PartnerOnboardingNav } from '@/components/partner-onboarding/partner-onboarding-nav';
import { PartnerOnboardingFooter } from '@/components/partner-onboarding/partner-onboarding-footer';

interface ActivationPreview {
  applicantName: string;
  referenceCode: string;
  roleTrack: 'AGENT' | 'BUILDER';
  loginEmail: string;
  expiresAt: string;
}

export function ActivateAccountClient() {
  const router = useRouter();
  const [token, setToken] = useState('');
  const [preview, setPreview] = useState<ActivationPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [activated, setActivated] = useState(false);

  // Extract token strictly from URL hash fragment (#token=...) so it never leaks in server logs or Referer headers.
  // Opening /activate via GET NEVER consumes the token or activates the account.
  useEffect(() => {
    const hash = typeof window !== 'undefined' ? window.location.hash : '';
    const match = hash.match(/token=([^&]+)/);
    const extracted = match ? decodeURIComponent(match[1]) : '';
    if (extracted && typeof window !== 'undefined') {
      // Clear token from browser URL bar immediately after reading into memory
      window.history.replaceState(null, '', '/activate');
    }
    setToken(extracted);

    if (!extracted) {
      setLoading(false);
      setError('No activation token found in your link. Open the official activation link from your email.');
      return;
    }

    fetch('/api/partner-onboarding/activate/inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: extracted }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.message || 'Activation link is invalid or expired.');
        setPreview(data);
      })
      .catch((err) => setError(err?.message || 'Unable to verify activation link.'))
      .finally(() => setLoading(false));
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 12) {
      setError('Password must be at least 12 characters with uppercase, lowercase, number, and symbol.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/partner-onboarding/activate/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.message || 'Account activation failed.');
      }
      setActivated(true);
      setTimeout(() => {
        router.push('/login');
      }, 1500);
    } catch (err: any) {
      setError(err?.message || 'Account activation failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F7F5F0] font-brand-sans text-[#0E1F1A]">
      <PartnerOnboardingNav active="programme" applyHref="/login" applyLabel="Partner Login" />

      <main className="mx-auto max-w-[560px] px-5 py-14">
        <div className="rounded-2xl border border-[#DCE5E1] bg-white p-7 shadow-sm md:p-9">
          <p className="font-brand-condensed text-[12px] font-semibold uppercase tracking-[0.16em] text-[#176B60]">
            Odibrick Partner Activation
          </p>
          <h1 className="mt-2 font-brand-serif text-[28px] font-semibold text-[#0E1F1A]">
            Set your password &amp; activate
          </h1>

          {loading ? (
            <p className="mt-5 text-[14px] text-[#5B6B63]">Verifying your activation invitation…</p>
          ) : activated ? (
            <div className="mt-6 rounded-xl border border-[#B8DEC9] bg-[#EAF6EF] p-5 text-[14px] text-[#11574E]">
              <strong>Account activated!</strong> Redirecting you to Partner Login…
              <div className="mt-3">
                <Link href="/login" className="font-semibold underline">
                  Proceed to Partner Login →
                </Link>
              </div>
            </div>
          ) : preview ? (
            <form onSubmit={handleSubmit} className="mt-6 space-y-5" autoComplete="off">
              <div className="rounded-xl border border-[#DCE5E1] bg-[#FAFBF9] p-4 text-[13px] space-y-1.5">
                <div>
                  <span className="text-[#5B6B63]">Partner:</span>{' '}
                  <strong className="text-[#0E1F1A]">{preview.applicantName}</strong>
                </div>
                <div>
                  <span className="text-[#5B6B63]">Application Ref:</span>{' '}
                  <strong className="font-mono text-[#133D31]">{preview.referenceCode}</strong>
                </div>
                <div>
                  <span className="text-[#5B6B63]">Approved Role:</span>{' '}
                  <strong className="text-[#0E1F1A]">{preview.roleTrack}</strong>
                </div>
                <div>
                  <span className="text-[#5B6B63]">Login Email:</span>{' '}
                  <strong className="text-[#0E1F1A]">{preview.loginEmail}</strong>
                </div>
              </div>

              <div>
                <label htmlFor="password" className="block text-[13px] font-semibold text-[#0E1F1A]">
                  Create strong password *
                </label>
                <input
                  id="password"
                  type="password"
                  required
                  minLength={12}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Min 12 chars: upper, lower, number, symbol"
                  className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#C6D4CE] px-3.5 text-[14px]"
                />
              </div>

              <div>
                <label htmlFor="confirmPassword" className="block text-[13px] font-semibold text-[#0E1F1A]">
                  Confirm password *
                </label>
                <input
                  id="confirmPassword"
                  type="password"
                  required
                  minLength={12}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your password"
                  className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#C6D4CE] px-3.5 text-[14px]"
                />
              </div>

              {error && (
                <div role="alert" className="rounded-lg border border-[#E5B8B3] bg-[#FDF3F2] px-4 py-3 text-[13px] text-[#9B3B2E]">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex min-h-[46px] w-full items-center justify-center rounded-lg bg-[#133D31] px-6 text-[14.5px] font-semibold text-white hover:bg-[#0B2A21] disabled:opacity-50"
              >
                {submitting ? 'Activating…' : 'Set Password & Activate Account'}
              </button>
            </form>
          ) : (
            <div className="mt-6 space-y-4">
              <div role="alert" className="rounded-lg border border-[#E5B8B3] bg-[#FDF3F2] px-4 py-3 text-[13px] text-[#9B3B2E]">
                {error || 'Activation link is invalid or expired.'}
              </div>
              <Link href="/login" className="inline-block text-[13.5px] font-medium text-[#133D31] underline">
                Go to Partner Login
              </Link>
            </div>
          )}
        </div>
      </main>

      <PartnerOnboardingFooter />
    </div>
  );
}
