import { cookies } from 'next/headers';

export const PARTNER_TESTER_SESSION_COOKIE = 'odb_partner_tester';

export interface PartnerInternalTesterStatus {
  internalTestingMode: boolean;
  authorized: boolean;
  submissionEnabled: boolean;
  expiresAt: string | null;
}

/**
 * Server-side only check for PARTNER_INTERNAL_TESTING_MODE.
 * Never exposed via NEXT_PUBLIC_* or client bundles.
 */
export function isPartnerInternalTestingMode(rawFlag?: string): boolean {
  const value = rawFlag !== undefined ? rawFlag : (process.env.PARTNER_INTERNAL_TESTING_MODE ?? '');
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

/**
 * Queries the backend's authoritative internal-access status endpoint forwarding
 * the HttpOnly tester cookie. Fails closed if the backend is unreachable or denies access.
 */
export async function getPartnerInternalTesterStatus(): Promise<PartnerInternalTesterStatus> {
  const testingMode = isPartnerInternalTestingMode();
  if (!testingMode) {
    return {
      internalTestingMode: false,
      authorized: true,
      submissionEnabled: true,
      expiresAt: null,
    };
  }

  const apiBase = (process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000').replace(/\/+$/, '');
  const cookieStore = await cookies();
  const testerCookie = cookieStore.get(PARTNER_TESTER_SESSION_COOKIE)?.value;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Odibrick-Expected-Mode': 'PARTNER_ONBOARDING',
  };
  if (testerCookie) {
    headers.Cookie = `${PARTNER_TESTER_SESSION_COOKIE}=${testerCookie}`;
  }

  try {
    const res = await fetch(`${apiBase}/api/partner-onboarding/internal-access/status`, {
      method: 'GET',
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return {
        internalTestingMode: true,
        authorized: false,
        submissionEnabled: false,
        expiresAt: null,
      };
    }
    const data = (await res.json()) as Partial<PartnerInternalTesterStatus>;
    return {
      internalTestingMode: true,
      authorized: data.authorized === true,
      submissionEnabled: data.submissionEnabled === true,
      expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : null,
    };
  } catch {
    return {
      internalTestingMode: true,
      authorized: false,
      submissionEnabled: false,
      expiresAt: null,
    };
  }
}
