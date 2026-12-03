/**
 * Native Netlify Edge Function code-based rate-limiting rule for partner login
 * (Phase 8G.3C.3A).
 *
 * Enforces per-domain, per-actual-client-IP throttling at Netlify's edge BEFORE
 * requests enter Next.js / AWS Lambda functions (which otherwise egress to Render
 * from rotating AWS Lambda IPs).
 *
 * - Strictly pass-through (`context.next()`): never reads or consumes the POST body,
 *   never logs credentials/tokens, and preserves Set-Cookie, Origin, 429, Retry-After,
 *   and Cache-Control: private, no-store headers verbatim.
 * - Complements (never replaces) Render's TRUST_PROXY=3 IP limit and normalized
 *   account-identifier login throttling (`AppThrottlerGuard`).
 * - Note: Netlify documents a possible asynchronous propagation delay of up to
 *   10 seconds before native edge blocking engages after threshold crossing.
 */

interface NetlifyEdgeContext {
  next: () => Promise<Response>;
}

export default async function partnerLoginRateLimit(
  _request: Request,
  context: NetlifyEdgeContext,
): Promise<Response> {
  return context.next();
}

export const config = {
  path: ['/api/auth/login', '/api/auth/login/*'],
  rateLimit: {
    windowLimit: 15,
    windowSize: 60,
    aggregateBy: ['ip', 'domain'] as const,
    action: 'rate_limit' as const,
  },
};
