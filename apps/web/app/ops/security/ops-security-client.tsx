'use client';

import { useState, useEffect, useCallback, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

interface MfaStatus {
  userId: number;
  email: string;
  roles: string[];
  mfaStatus: string;
  enrolledAt: string | null;
  lastVerifiedAt: string | null;
  remainingRecoveryCodes: number;
}

export function OpsSecurityClient() {
  const router = useRouter();
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  // Regenerate recovery codes state
  const [regenTotp, setRegenTotp] = useState('');
  const [regenCodes, setRegenCodes] = useState<string[]>([]);
  const [regenBusy, setRegenBusy] = useState(false);
  const [regenMsg, setRegenMsg] = useState<string | null>(null);
  const [regenErr, setRegenErr] = useState<string | null>(null);

  // Revoke all sessions state
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeMsg, setRevokeMsg] = useState<string | null>(null);

  // Admin / SuperAdmin controlled staff MFA reset state
  const [targetUserId, setTargetUserId] = useState('');
  const [resetTotp, setResetTotp] = useState('');
  const [resetReason, setResetReason] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [resetMsg, setResetMsg] = useState<string | null>(null);
  const [resetErr, setResetErr] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setAuthError(null);
    try {
      const res = await fetch('/api/ops/auth/mfa/status');
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(
          body.message || 'MFA-verified staff session required. Please sign in at /ops/login.',
        );
      }
      const data = await res.json();
      setStatus(data);
    } catch (err: any) {
      setAuthError(err?.message || 'Unable to load staff MFA status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  async function handleRegenerate(e: FormEvent) {
    e.preventDefault();
    setRegenBusy(true);
    setRegenErr(null);
    setRegenMsg(null);
    try {
      const res = await fetch('/api/ops/auth/mfa/recovery-codes/regenerate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Odibrick-Ops-Csrf': '1' },
        body: JSON.stringify({ currentTotpCode: regenTotp.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || 'Unable to regenerate recovery codes.');
      }
      setRegenCodes(Array.isArray(data.recoveryCodes) ? data.recoveryCodes : []);
      setRegenTotp('');
      setRegenMsg('Previous recovery codes invalidated. Store the new codes offline immediately.');
      await loadStatus();
    } catch (err: any) {
      setRegenErr(err?.message || 'Recovery code regeneration failed.');
    } finally {
      setRegenBusy(false);
    }
  }

  async function handleRevokeAllSessions() {
    setRevokeBusy(true);
    setRevokeMsg(null);
    try {
      const res = await fetch('/api/ops/auth/sessions/revoke-all', {
        method: 'POST',
        headers: { 'X-Odibrick-Ops-Csrf': '1' },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || 'Unable to revoke active sessions.');
      }
      setRevokeMsg('All active staff sessions revoked. Redirecting to Staff Sign In…');
      setTimeout(() => router.push('/ops/login'), 1200);
    } catch (err: any) {
      setAuthError(err?.message || 'Failed to revoke sessions.');
    } finally {
      setRevokeBusy(false);
    }
  }

  async function handleControlledReset(e: FormEvent) {
    e.preventDefault();
    setResetBusy(true);
    setResetErr(null);
    setResetMsg(null);
    try {
      const parsedId = Number(targetUserId.trim());
      if (!Number.isInteger(parsedId) || parsedId <= 0) {
        throw new Error('Enter a valid positive numeric staff user ID.');
      }
      const res = await fetch(`/api/ops/auth/mfa/reset/${parsedId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Odibrick-Ops-Csrf': '1' },
        body: JSON.stringify({
          currentTotpCode: resetTotp.trim(),
          reason: resetReason.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || 'MFA reset denied.');
      }
      setResetMsg(
        `MFA reset completed for staff user #${data.targetUserId}. All active sessions for that account have been revoked and mandatory re-enrollment is required on next login.`,
      );
      setTargetUserId('');
      setResetTotp('');
      setResetReason('');
    } catch (err: any) {
      setResetErr(err?.message || 'Unable to reset staff MFA.');
    } finally {
      setResetBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F7F5F0] font-brand-sans text-[#0E1F1A]">
      <header className="brickgrid bg-[#133D31] text-white">
        <div className="mx-auto flex max-w-[1120px] flex-wrap items-center justify-between gap-4 px-5 py-5 md:px-8">
          <div className="flex items-center gap-3">
            <img
              src="/brand/odibrick-monogram.png"
              alt="Odibrick"
              width={32}
              height={32}
              className="h-8 w-8 rounded-md bg-white/10 p-0.5"
            />
            <div>
              <span className="font-brand-condensed text-[11px] font-semibold uppercase tracking-[0.16em] text-[#A9D0C6]">
                Internal Partner Operations · ops.odibrick.com
              </span>
              <h1 className="font-brand-serif text-[22px] font-semibold leading-tight text-white">
                Staff Security &amp; Multi-Factor Authentication
              </h1>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 text-[12.5px]">
            <Link
              href="/ops/partner-applications"
              className="rounded-full border border-white/25 bg-white/10 px-3.5 py-1 font-medium text-white transition hover:bg-white/20"
            >
              ← Partner KYC Queue
            </Link>
            <Link
              href="/ops/login"
              className="rounded-full border border-[#A9D0C6]/40 px-3.5 py-1 font-medium text-[#E5F2EE] transition hover:bg-white/10"
            >
              Staff Sign In
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1120px] space-y-6 px-5 py-8 md:px-8">
        {authError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#F1C5C0] bg-[#FBE4E2] px-5 py-4 text-[13.5px] text-[#9B3B2E]"
          >
            <span>{authError}</span>
            <Link
              href="/ops/login"
              className="rounded-lg bg-[#9B3B2E] px-3.5 py-1.5 text-[12.5px] font-semibold text-white hover:bg-[#7F2E23]"
            >
              Sign in with MFA
            </Link>
          </div>
        )}

        {/* Section 1: Current MFA Status */}
        <section className="rounded-2xl border border-[#DCE5E1] bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#EDF1EF] pb-4">
            <div>
              <span className="font-brand-condensed text-[11px] font-semibold uppercase tracking-[0.14em] text-[#2C5A4C]">
                Account Assurance
              </span>
              <h2 className="mt-0.5 font-brand-serif text-[22px] font-semibold text-[#133D31]">
                Your Staff MFA Status
              </h2>
            </div>
            <span
              className={`rounded-full px-3.5 py-1 text-[12px] font-semibold ${
                status?.mfaStatus === 'ACTIVE'
                  ? 'bg-[#D6F0E3] text-[#11574E]'
                  : 'bg-[#F6EEDC] text-[#7A5413]'
              }`}
            >
              {loading ? 'Checking…' : status?.mfaStatus ?? 'MFA Verification Required'}
            </span>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-[#E7EEEC] bg-[#FAF8F4] p-4">
              <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#5B6B63]">
                Authenticator Method
              </span>
              <strong className="mt-1 block text-[15px] text-[#133D31]">
                RFC 6238 TOTP (6-digit · 30s)
              </strong>
            </div>
            <div className="rounded-xl border border-[#E7EEEC] bg-[#FAF8F4] p-4">
              <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#5B6B63]">
                Remaining Recovery Codes
              </span>
              <strong className="mt-1 block font-brand-serif text-[22px] text-[#133D31]">
                {status ? status.remainingRecoveryCodes : '—'}
              </strong>
            </div>
            <div className="rounded-xl border border-[#E7EEEC] bg-[#FAF8F4] p-4">
              <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#5B6B63]">
                Last MFA Verification
              </span>
              <strong className="mt-1 block text-[14px] text-[#133D31]">
                {status?.lastVerifiedAt
                  ? new Date(status.lastVerifiedAt).toLocaleString('en-IN')
                  : '—'}
              </strong>
            </div>
          </div>
        </section>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Section 2: Regenerate Recovery Codes */}
          <section className="rounded-2xl border border-[#DCE5E1] bg-white p-6 shadow-sm">
            <span className="font-brand-condensed text-[11px] font-semibold uppercase tracking-[0.14em] text-[#2C5A4C]">
              Backup Access
            </span>
            <h2 className="mt-0.5 font-brand-serif text-[20px] font-semibold text-[#133D31]">
              Regenerate Single-Use Recovery Codes
            </h2>
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#485952]">
              Generates 10 fresh recovery codes and immediately invalidates all unused previous
              codes. Confirm with a live 6-digit code from your authenticator app.
            </p>

            {regenErr && (
              <div className="mt-4 rounded-xl border border-[#F1C5C0] bg-[#FBE4E2] px-4 py-2.5 text-[13px] text-[#9B3B2E]">
                {regenErr}
              </div>
            )}
            {regenMsg && (
              <div className="mt-4 rounded-xl border border-[#BFE4D4] bg-[#E8F6EF] px-4 py-2.5 text-[13px] text-[#11574E]">
                {regenMsg}
              </div>
            )}

            <form onSubmit={handleRegenerate} className="mt-4 space-y-3.5">
              <div>
                <label htmlFor="regen-totp" className="block text-[13px] font-medium text-[#1D322B]">
                  Current 6-digit TOTP code
                </label>
                <input
                  id="regen-totp"
                  type="text"
                  inputMode="numeric"
                  required
                  value={regenTotp}
                  onChange={(e) => setRegenTotp(e.target.value)}
                  placeholder="123456"
                  className="mt-1 w-full rounded-xl border border-[#CEDAD5] bg-[#FCFBF9] px-3.5 py-2.5 font-mono text-[15px] tracking-[0.18em] focus:border-[#133D31] focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={regenBusy}
                className="w-full rounded-xl bg-[#133D31] px-4 py-2.5 text-[14px] font-semibold text-white transition hover:bg-[#0E2E25] disabled:opacity-60"
              >
                {regenBusy ? 'Regenerating…' : 'Regenerate 10 recovery codes'}
              </button>
            </form>

            {regenCodes.length > 0 && (
              <div className="mt-4 grid grid-cols-2 gap-2 rounded-xl border border-[#DCE5E1] bg-[#FAF8F4] p-3.5 font-mono text-[13px] font-semibold text-[#133D31]">
                {regenCodes.map((c) => (
                  <div key={c} className="rounded-lg bg-white px-2.5 py-1.5 text-center ring-1 ring-[#E4EAE7]">
                    {c}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Section 3: Session Revocation */}
          <section className="rounded-2xl border border-[#DCE5E1] bg-white p-6 shadow-sm">
            <span className="font-brand-condensed text-[11px] font-semibold uppercase tracking-[0.14em] text-[#2C5A4C]">
              Session Hygiene
            </span>
            <h2 className="mt-0.5 font-brand-serif text-[20px] font-semibold text-[#133D31]">
              Revoke All Active Staff Sessions
            </h2>
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#485952]">
              Increments your account session version and immediately invalidates every active access
              and refresh token across all browsers and devices. You will be signed out immediately.
            </p>
            {revokeMsg && (
              <div className="mt-4 rounded-xl border border-[#BFE4D4] bg-[#E8F6EF] px-4 py-2.5 text-[13px] text-[#11574E]">
                {revokeMsg}
              </div>
            )}
            <button
              type="button"
              disabled={revokeBusy}
              onClick={handleRevokeAllSessions}
              className="mt-5 w-full rounded-xl border border-[#9B3B2E] bg-[#FBE4E2] px-4 py-2.5 text-[14px] font-semibold text-[#9B3B2E] transition hover:bg-[#F5D3CF] disabled:opacity-60"
            >
              {revokeBusy ? 'Revoking sessions…' : 'Revoke all active sessions & sign out'}
            </button>
          </section>
        </div>

        {/* Section 4: Admin / SuperAdmin Controlled Staff MFA Reset */}
        <section className="rounded-2xl border border-[#DCE5E1] bg-white p-6 shadow-sm">
          <span className="font-brand-condensed text-[11px] font-semibold uppercase tracking-[0.14em] text-[#2C5A4C]">
            Role-Hierarchical Governance · ADMIN &amp; SUPER_ADMIN Only
          </span>
          <h2 className="mt-0.5 font-brand-serif text-[20px] font-semibold text-[#133D31]">
            Controlled Staff MFA Reset
          </h2>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#485952]">
            Use only after out-of-band identity verification for a staff member who lost both their
            authenticator device and recovery codes. <strong>ADMIN</strong> may reset{' '}
            <code>KYC_TEAM</code> accounts; <strong>SUPER_ADMIN</strong> may reset{' '}
            <code>ADMIN</code> and <code>KYC_TEAM</code> accounts. <code>SUPER_ADMIN</code> MFA
            resets require the documented break-glass procedure.
          </p>

          {resetErr && (
            <div className="mt-4 rounded-xl border border-[#F1C5C0] bg-[#FBE4E2] px-4 py-2.5 text-[13px] text-[#9B3B2E]">
              {resetErr}
            </div>
          )}
          {resetMsg && (
            <div className="mt-4 rounded-xl border border-[#BFE4D4] bg-[#E8F6EF] px-4 py-2.5 text-[13px] text-[#11574E]">
              {resetMsg}
            </div>
          )}

          <form onSubmit={handleControlledReset} className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label htmlFor="reset-uid" className="block text-[13px] font-medium text-[#1D322B]">
                Target Staff User ID
              </label>
              <input
                id="reset-uid"
                type="number"
                min={1}
                required
                value={targetUserId}
                onChange={(e) => setTargetUserId(e.target.value)}
                placeholder="e.g. 42"
                className="mt-1 w-full rounded-xl border border-[#CEDAD5] bg-[#FCFBF9] px-3.5 py-2.5 text-[14px] focus:border-[#133D31] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="reset-totp" className="block text-[13px] font-medium text-[#1D322B]">
                Your Live 6-Digit TOTP Code
              </label>
              <input
                id="reset-totp"
                type="text"
                inputMode="numeric"
                required
                value={resetTotp}
                onChange={(e) => setResetTotp(e.target.value)}
                placeholder="123456"
                className="mt-1 w-full rounded-xl border border-[#CEDAD5] bg-[#FCFBF9] px-3.5 py-2.5 font-mono text-[14.5px] tracking-[0.16em] focus:border-[#133D31] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="reset-reason" className="block text-[13px] font-medium text-[#1D322B]">
                Audit Reason (min 10 chars)
              </label>
              <input
                id="reset-reason"
                type="text"
                minLength={10}
                required
                value={resetReason}
                onChange={(e) => setResetReason(e.target.value)}
                placeholder="Lost device verified via HR ticket #..."
                className="mt-1 w-full rounded-xl border border-[#CEDAD5] bg-[#FCFBF9] px-3.5 py-2.5 text-[14px] focus:border-[#133D31] focus:outline-none"
              />
            </div>
            <div className="md:col-span-3">
              <button
                type="submit"
                disabled={resetBusy}
                className="rounded-xl bg-[#133D31] px-5 py-2.5 text-[14px] font-semibold text-white transition hover:bg-[#0E2E25] disabled:opacity-60"
              >
                {resetBusy ? 'Resetting MFA…' : 'Reset target staff MFA & revoke sessions'}
              </button>
            </div>
          </form>
        </section>
      </main>
    </div>
  );
}
