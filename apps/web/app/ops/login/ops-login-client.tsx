'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

type Stage = 'PASSWORD' | 'ENROLL_AUTH' | 'ENROLL' | 'RECOVERY_ACK' | 'VERIFY_TOTP' | 'VERIFY_RECOVERY';

interface EnrollPayload {
  qrDataUrl: string;
  manualSecret: string;
  issuer: string;
  accountLabel: string;
  periodSeconds: number;
  digits: number;
}

export function OpsLoginClient() {
  const router = useRouter();
  const [stage, setStage] = useState<Stage>('PASSWORD');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [enrollmentAuthCode, setEnrollmentAuthCode] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [enrollData, setEnrollData] = useState<EnrollPayload | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [copiedRecovery, setCopiedRecovery] = useState(false);
  const [savedConfirmed, setSavedConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  async function handlePasswordSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setInfoMessage(null);
    try {
      const res = await fetch('/api/ops/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Odibrick-Ops-Csrf': '1' },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || 'Invalid credentials or staff access unavailable.');
      }
      setPassword('');
      if (data.enrollmentRequired) {
        setStage('ENROLL_AUTH');
      } else {
        setStage('VERIFY_TOTP');
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleBeginEnrollment(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const enrollRes = await fetch('/api/ops/auth/mfa/enroll/begin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Odibrick-Ops-Csrf': '1' },
        body: JSON.stringify({ enrollmentAuthorizationCode: enrollmentAuthCode.trim() }),
      });
      const enrollJson = await enrollRes.json().catch(() => ({}));
      if (!enrollRes.ok) {
        throw new Error(enrollJson.message || 'Invalid or expired enrollment authorization code.');
      }
      setEnrollmentAuthCode('');
      setEnrollData(enrollJson);
      setStage('ENROLL');
    } catch (err: any) {
      setError(err?.message || 'Unable to begin authenticator enrollment.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmEnrollment(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/ops/auth/mfa/enroll/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Odibrick-Ops-Csrf': '1' },
        body: JSON.stringify({ code: totpCode.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || 'Invalid 6-digit authenticator code.');
      }
      setRecoveryCodes(Array.isArray(data.recoveryCodes) ? data.recoveryCodes : []);
      setEnrollData(null);
      setTotpCode('');
      setStage('RECOVERY_ACK');
    } catch (err: any) {
      setError(err?.message || 'Unable to confirm authenticator enrollment.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVerifyTotp(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/ops/auth/mfa/verify-totp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Odibrick-Ops-Csrf': '1' },
        body: JSON.stringify({ code: totpCode.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || 'Invalid authenticator code.');
      }
      router.push('/ops/partner-applications');
    } catch (err: any) {
      setError(err?.message || 'Unable to verify authenticator code.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVerifyRecovery(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/ops/auth/mfa/verify-recovery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Odibrick-Ops-Csrf': '1' },
        body: JSON.stringify({ recoveryCode: recoveryCode.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || 'Invalid recovery code.');
      }
      setInfoMessage(
        `Recovery code accepted. ${data.remainingRecoveryCodes ?? 0} recovery code(s) remaining. Redirecting…`,
      );
      router.push('/ops/partner-applications');
    } catch (err: any) {
      setError(err?.message || 'Unable to verify recovery code.');
    } finally {
      setSubmitting(false);
    }
  }

  async function copyRecoveryCodes() {
    if (!recoveryCodes.length) return;
    try {
      await navigator.clipboard.writeText(recoveryCodes.join('\n'));
      setCopiedRecovery(true);
    } catch {
      setError('Clipboard access unavailable — please write down your recovery codes manually.');
    }
  }

  function downloadRecoveryCodes() {
    if (!recoveryCodes.length) return;
    const blob = new Blob(
      [
        `Odibrick Partner Operations — Single-Use Staff MFA Recovery Codes\n`,
        `Store offline in your approved password manager. Each code works once.\n\n`,
        recoveryCodes.join('\n'),
        `\n`,
      ],
      { type: 'text/plain;charset=utf-8' },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'odibrick-staff-mfa-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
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
              <h1 className="font-brand-serif text-[20px] font-semibold leading-tight text-white">
                Staff Authentication &amp; Mandatory MFA
              </h1>
            </div>
          </div>
          <span className="rounded-full border border-white/20 bg-white/10 px-3 py-1 text-[12px] text-[#C6D9D1]">
            KYC_TEAM · ADMIN · SUPER_ADMIN
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-[560px] px-5 py-10 md:py-14">
        <section className="rounded-2xl border border-[#DCE5E1] bg-white p-6 shadow-sm sm:p-8">
          <div className="mb-6 flex items-center justify-between gap-2 border-b border-[#EDF1EF] pb-4">
            <div>
              <p className="font-brand-condensed text-[11px] font-semibold uppercase tracking-[0.14em] text-[#2C5A4C]">
                {stage === 'PASSWORD' && 'Step 1 of 2 · Staff Password'}
                {stage === 'ENROLL_AUTH' && 'Step 2 of 2 · Controlled Enrollment Authorization'}
                {stage === 'ENROLL' && 'Step 2 of 2 · Mandatory Authenticator Setup'}
                {stage === 'RECOVERY_ACK' && 'Enrollment Complete · Save Recovery Codes'}
                {stage === 'VERIFY_TOTP' && 'Step 2 of 2 · Authenticator Verification'}
                {stage === 'VERIFY_RECOVERY' && 'Step 2 of 2 · Recovery Code Sign-In'}
              </p>
              <h2 className="mt-1 font-brand-serif text-[24px] font-semibold text-[#133D31]">
                {stage === 'PASSWORD' && 'Sign in to Partner Operations'}
                {stage === 'ENROLL_AUTH' && 'Enter enrollment authorization code'}
                {stage === 'ENROLL' && 'Set up your authenticator app'}
                {stage === 'RECOVERY_ACK' && 'Save your one-time recovery codes'}
                {stage === 'VERIFY_TOTP' && 'Enter 6-digit authenticator code'}
                {stage === 'VERIFY_RECOVERY' && 'Use a single-use recovery code'}
              </h2>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-[#F1C5C0] bg-[#FBE4E2] px-4 py-3 text-[13.5px] text-[#9B3B2E]"
            >
              {error}
            </div>
          )}

          {infoMessage && (
            <div className="mb-5 rounded-xl border border-[#BFE4D4] bg-[#E8F6EF] px-4 py-3 text-[13.5px] text-[#11574E]">
              {infoMessage}
            </div>
          )}

          {stage === 'PASSWORD' && (
            <form onSubmit={handlePasswordSubmit} className="space-y-4">
              <p className="text-[13.5px] leading-relaxed text-[#485952]">
                Restricted to authorized Odibrick internal staff. Every session requires a verified
                TOTP authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, or
                Bitwarden).
              </p>
              <div>
                <label htmlFor="ops-email" className="block text-[13px] font-medium text-[#1D322B]">
                  Staff email
                </label>
                <input
                  id="ops-email"
                  type="email"
                  required
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="reviewer@odibrick.com"
                  className="mt-1.5 w-full rounded-xl border border-[#CEDAD5] bg-[#FCFBF9] px-3.5 py-2.5 text-[14.5px] text-[#0E1F1A] focus:border-[#133D31] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="ops-password" className="block text-[13px] font-medium text-[#1D322B]">
                  Password
                </label>
                <input
                  id="ops-password"
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter staff password"
                  className="mt-1.5 w-full rounded-xl border border-[#CEDAD5] bg-[#FCFBF9] px-3.5 py-2.5 text-[14.5px] text-[#0E1F1A] focus:border-[#133D31] focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-[#133D31] px-4 py-3 text-[14.5px] font-semibold text-white transition hover:bg-[#0E2E25] disabled:opacity-60"
              >
                {submitting ? 'Verifying credentials…' : 'Continue to MFA verification'}
              </button>
            </form>
          )}

          {stage === 'ENROLL_AUTH' && (
            <form onSubmit={handleBeginEnrollment} className="space-y-4">
              <p className="text-[13.5px] leading-relaxed text-[#485952]">
                Initial or reset MFA enrollment requires a one-time authorization code issued
                out-of-band by an authorized Odibrick administrator (or the audited break-glass
                operator for SUPER_ADMIN accounts).
              </p>
              <div>
                <label htmlFor="enroll-auth-code" className="block text-[13px] font-medium text-[#1D322B]">
                  One-time enrollment authorization code
                </label>
                <input
                  id="enroll-auth-code"
                  type="text"
                  required
                  autoComplete="off"
                  value={enrollmentAuthCode}
                  onChange={(e) => setEnrollmentAuthCode(e.target.value)}
                  placeholder="ABCD-EFGH-2345-6789"
                  className="mt-1.5 w-full rounded-xl border border-[#CEDAD5] bg-[#FCFBF9] px-3.5 py-2.5 text-center font-mono text-[15px] uppercase tracking-[0.14em] text-[#0E1F1A] focus:border-[#133D31] focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-[#133D31] px-4 py-3 text-[14.5px] font-semibold text-white transition hover:bg-[#0E2E25] disabled:opacity-60"
              >
                {submitting ? 'Verifying authorization…' : 'Begin authenticator setup'}
              </button>
            </form>
          )}

          {stage === 'ENROLL' && enrollData && (
            <form onSubmit={handleConfirmEnrollment} className="space-y-5">
              <p className="text-[13.5px] leading-relaxed text-[#485952]">
                Scan this locally generated QR code using your authenticator app, or enter the manual
                setup key below. No secret is sent to any third-party service.
              </p>
              <div className="flex flex-col items-center rounded-xl border border-[#DCE5E1] bg-[#FAF8F4] p-5">
                <img
                  src={enrollData.qrDataUrl}
                  alt="TOTP Authenticator QR Code"
                  width={200}
                  height={200}
                  className="h-[200px] w-[200px] rounded-lg border border-[#E4EAE7] bg-white p-2"
                />
                <div className="mt-4 w-full text-center">
                  <span className="block text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5B6B63]">
                    Manual Setup Key (Base32)
                  </span>
                  <code className="mt-1 inline-block break-all rounded-lg bg-white px-3 py-1.5 font-mono text-[13px] font-semibold text-[#133D31] ring-1 ring-[#DCE5E1]">
                    {enrollData.manualSecret}
                  </code>
                  <p className="mt-1.5 text-[12px] text-[#5B6B63]">
                    Issuer: <strong>{enrollData.issuer}</strong> · Account: {enrollData.accountLabel}
                  </p>
                </div>
              </div>
              <div>
                <label htmlFor="enroll-totp" className="block text-[13px] font-medium text-[#1D322B]">
                  Confirm 6-digit code from your authenticator app
                </label>
                <input
                  id="enroll-totp"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9\s-]{6,8}"
                  required
                  autoComplete="one-time-code"
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="123456"
                  className="mt-1.5 w-full rounded-xl border border-[#CEDAD5] bg-[#FCFBF9] px-3.5 py-2.5 text-center font-mono text-[18px] tracking-[0.22em] text-[#0E1F1A] focus:border-[#133D31] focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-[#133D31] px-4 py-3 text-[14.5px] font-semibold text-white transition hover:bg-[#0E2E25] disabled:opacity-60"
              >
                {submitting ? 'Activating MFA…' : 'Confirm & activate authenticator'}
              </button>
            </form>
          )}

          {stage === 'RECOVERY_ACK' && (
            <div className="space-y-5">
              <div className="rounded-xl border border-[#F2D5A7] bg-[#FDF6E8] p-4 text-[13px] leading-relaxed text-[#7A5413]">
                <strong>Shown once only.</strong> Save these 10 single-use recovery codes in an
                approved offline password manager. Odibrick stores only cryptographic hashes and
                cannot display them again.
              </div>
              <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-[#DCE5E1] bg-[#FAF8F4] p-4 font-mono text-[13.5px] font-semibold text-[#133D31]">
                {recoveryCodes.map((code) => (
                  <div
                    key={code}
                    className="rounded-lg bg-white px-3 py-2 text-center ring-1 ring-[#E4EAE7]"
                  >
                    {code}
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={copyRecoveryCodes}
                  className="flex-1 rounded-xl border border-[#133D31] bg-white px-4 py-2.5 text-[13.5px] font-semibold text-[#133D31] transition hover:bg-[#F0F5F3]"
                >
                  {copiedRecovery ? 'Copied to clipboard' : 'Copy codes'}
                </button>
                <button
                  type="button"
                  onClick={downloadRecoveryCodes}
                  className="flex-1 rounded-xl border border-[#133D31] bg-white px-4 py-2.5 text-[13.5px] font-semibold text-[#133D31] transition hover:bg-[#F0F5F3]"
                >
                  Download .txt
                </button>
              </div>
              <label className="flex items-start gap-2.5 text-[13px] text-[#2F423B]">
                <input
                  type="checkbox"
                  checked={savedConfirmed}
                  onChange={(e) => setSavedConfirmed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#133D31]"
                />
                <span>I have securely stored these recovery codes and understand each works once.</span>
              </label>
              <button
                type="button"
                disabled={!savedConfirmed}
                onClick={() => router.push('/ops/partner-applications')}
                className="w-full rounded-xl bg-[#133D31] px-4 py-3 text-[14.5px] font-semibold text-white transition hover:bg-[#0E2E25] disabled:cursor-not-allowed disabled:opacity-50"
              >
                Continue to Partner Operations Queue
              </button>
            </div>
          )}

          {stage === 'VERIFY_TOTP' && (
            <form onSubmit={handleVerifyTotp} className="space-y-4">
              <p className="text-[13.5px] leading-relaxed text-[#485952]">
                Open your authenticator app and enter the current 6-digit code for Odibrick Partner
                Operations.
              </p>
              <div>
                <label htmlFor="verify-totp" className="block text-[13px] font-medium text-[#1D322B]">
                  6-digit authenticator code
                </label>
                <input
                  id="verify-totp"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9\s-]{6,8}"
                  required
                  autoComplete="one-time-code"
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="123456"
                  className="mt-1.5 w-full rounded-xl border border-[#CEDAD5] bg-[#FCFBF9] px-3.5 py-2.5 text-center font-mono text-[18px] tracking-[0.22em] text-[#0E1F1A] focus:border-[#133D31] focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-[#133D31] px-4 py-3 text-[14.5px] font-semibold text-white transition hover:bg-[#0E2E25] disabled:opacity-60"
              >
                {submitting ? 'Verifying…' : 'Verify & enter Partner Operations'}
              </button>
              <div className="flex items-center justify-between pt-2 text-[13px]">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setStage('VERIFY_RECOVERY');
                  }}
                  className="font-medium text-[#133D31] underline underline-offset-2 hover:text-[#0E2E25]"
                >
                  Use a recovery code instead
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setTotpCode('');
                    setStage('PASSWORD');
                  }}
                  className="text-[#5B6B63] hover:text-[#0E1F1A]"
                >
                  Start over
                </button>
              </div>
            </form>
          )}

          {stage === 'VERIFY_RECOVERY' && (
            <form onSubmit={handleVerifyRecovery} className="space-y-4">
              <p className="text-[13.5px] leading-relaxed text-[#485952]">
                Enter one of your unused single-use recovery codes (format{' '}
                <code className="rounded bg-[#F0F4F2] px-1.5 py-0.5 font-mono text-[12px]">
                  XXXXX-XXXXX
                </code>
                ).
              </p>
              <div>
                <label htmlFor="verify-recovery" className="block text-[13px] font-medium text-[#1D322B]">
                  Recovery code
                </label>
                <input
                  id="verify-recovery"
                  type="text"
                  required
                  autoComplete="off"
                  value={recoveryCode}
                  onChange={(e) => setRecoveryCode(e.target.value)}
                  placeholder="ABCDE-12345"
                  className="mt-1.5 w-full rounded-xl border border-[#CEDAD5] bg-[#FCFBF9] px-3.5 py-2.5 text-center font-mono text-[16px] uppercase tracking-[0.14em] text-[#0E1F1A] focus:border-[#133D31] focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-[#133D31] px-4 py-3 text-[14.5px] font-semibold text-white transition hover:bg-[#0E2E25] disabled:opacity-60"
              >
                {submitting ? 'Verifying recovery code…' : 'Sign in with recovery code'}
              </button>
              <div className="flex items-center justify-between pt-2 text-[13px]">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setStage('VERIFY_TOTP');
                  }}
                  className="font-medium text-[#133D31] underline underline-offset-2 hover:text-[#0E2E25]"
                >
                  Back to authenticator code
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setRecoveryCode('');
                    setStage('PASSWORD');
                  }}
                  className="text-[#5B6B63] hover:text-[#0E1F1A]"
                >
                  Start over
                </button>
              </div>
            </form>
          )}
        </section>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 px-1 text-[12.5px] text-[#5B6B63]">
          <span>Protected by server-enforced TOTP MFA &amp; audit logging</span>
          <Link href="/ops/security" className="font-medium text-[#133D31] hover:underline">
            Staff Security Centre →
          </Link>
        </div>
      </main>
    </div>
  );
}
