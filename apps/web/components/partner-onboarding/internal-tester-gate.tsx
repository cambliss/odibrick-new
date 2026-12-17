'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';

export function InternalTesterGate({ roleLabel }: { roleLabel: 'Agent' | 'Builder' }) {
  const router = useRouter();
  const [accessCode, setAccessCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = accessCode.trim();
    if (!trimmed) {
      setError('Enter your internal tester access code.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/partner-onboarding/internal-access/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accessCode: trimmed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          typeof data?.message === 'string'
            ? data.message
            : 'Invalid or unavailable internal tester access code.',
        );
        return;
      }
      setAccessCode('');
      router.refresh();
    } catch {
      setError('Unable to reach the verification service. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="min-h-screen bg-[#0b1220] text-slate-100 flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/80 p-8 shadow-xl">
        <p className="text-xs font-semibold uppercase tracking-widest text-amber-400">
          Restricted Internal Testing
        </p>
        <h1 className="mt-2 text-2xl font-semibold text-white">
          {roleLabel} Onboarding Access
        </h1>
        <p className="mt-2 text-sm text-slate-400">
          Partner onboarding is currently restricted to authorized internal testers. Enter the
          server-issued access code to unlock a short-lived testing session.
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="internal-access-code" className="block text-sm font-medium text-slate-200">
              Internal Access Code
            </label>
            <input
              id="internal-access-code"
              type="password"
              autoComplete="off"
              value={accessCode}
              onChange={(e) => setAccessCode(e.target.value)}
              disabled={submitting}
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
              placeholder="Enter internal access code"
              required
            />
          </div>

          {error && (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-200">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
          >
            {submitting ? 'Verifying…' : 'Unlock Internal Testing Session'}
          </button>
        </form>

        <div className="mt-6 border-t border-slate-800 pt-4 text-center text-xs text-slate-400">
          Existing partner?{' '}
          <Link href="/login" className="text-amber-400 hover:underline">
            Sign in to My Properties
          </Link>
        </div>
      </div>
    </main>
  );
}
