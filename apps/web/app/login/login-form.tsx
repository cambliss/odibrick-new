'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, ErrorNote } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { GoogleAuthButton } from '@/components/auth/google-auth-button';
import { PARTNER_HOME } from '@/lib/partner-routes';

export function LoginForm({
  next,
  initialError,
  partnerMode = false,
}: {
  next?: string;
  initialError?: string;
  partnerMode?: boolean;
}) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<{
        user?: { contactVerified?: boolean };
        verificationRequired?: boolean;
      }>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
      if (partnerMode) {
        // Authorized partners go straight to My Properties: never /verify-contact, /dashboard/kyc
        // or the general dashboard. `next` was already reduced to a validated partner path.
        router.push(next ?? PARTNER_HOME);
      } else if (res?.verificationRequired) {
        const verifyTarget = next
          ? `/verify-contact?next=${encodeURIComponent(next)}`
          : '/verify-contact';
        router.push(verifyTarget);
      } else {
        router.push(next ?? '/dashboard');
      }
      router.refresh();
    } catch (err) {
      // The API deliberately returns one message for both wrong email and
      // wrong password, so this does not leak which accounts exist.
      setError(err instanceof ApiError ? err.message : 'Could not sign in. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {partnerMode ? null : <GoogleAuthButton mode="login" next={next} onError={setError} />}

      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label" htmlFor="email">
            Email
          </label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            aria-invalid={!!error}
            aria-describedby={error ? 'login-error' : undefined}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="field"
            placeholder="you@example.com"
          />
        </div>

        <div>
          <div className="flex items-baseline justify-between">
            <label className="label" htmlFor="password">
              Password
            </label>
            {partnerMode ? null : (
              <a href="/support" className="text-[13px] text-muted hover:text-ink hover:underline">
                Forgot password?
              </a>
            )}
          </div>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            aria-invalid={!!error}
            aria-describedby={error ? 'login-error' : undefined}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="field"
          />
        </div>

        {error ? <ErrorNote id="login-error">{error}</ErrorNote> : null}

        <Button type="submit" disabled={busy} full size="lg">
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>

        {partnerMode ? (
          <p className="hint">Contact the Odibrick team for account or password assistance.</p>
        ) : (
          <p className="hint">
            Sessions use secure, http-only cookies. Your token is never stored where a script on the page
            could read it.
          </p>
        )}
      </form>
    </div>
  );
}
