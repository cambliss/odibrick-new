import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  PARTNER_HOME,
  PARTNER_LOGIN,
  PARTNER_LISTED_NOTICE,
  PARTNER_STATUS_TABS,
  FULL_STATUS_TABS,
  decidePartnerRoute,
  finalListingAction,
  isPartnerAllowedPath,
  isPartnerPublicOnboardingPath,
  isPartnerSessionAuthorized,
  needsSessionCheck,
  propertyStatusLabel,
  removalControls,
  sanitizePartnerNext,
} from './partner-routes.ts';
import { isPartnerPublicOnboardingEnabled, resolveWebAccessMode } from './access-mode.ts';

test('decidePartnerRoute: unauthenticated / redirects to /login; valid authenticated / redirects to My Properties', () => {
  assert.deepEqual(
    decidePartnerRoute({ pathname: '/', hasSessionCookie: false, session: 'none' }),
    { action: 'redirect', to: PARTNER_LOGIN },
  );
  assert.deepEqual(
    decidePartnerRoute({ pathname: '/', hasSessionCookie: true, session: 'valid' }),
    { action: 'redirect', to: PARTNER_HOME },
  );
  // Stale/revoked cookie on / is NOT treated as valid session
  assert.deepEqual(
    decidePartnerRoute({ pathname: '/', hasSessionCookie: true, session: 'invalid' }),
    { action: 'redirect', to: PARTNER_LOGIN },
  );
});

test('decidePartnerRoute: /login redirects only for backend-verified sessions (prevents redirect loops on revoked cookies)', () => {
  assert.deepEqual(
    decidePartnerRoute({ pathname: '/login', hasSessionCookie: true, session: 'valid' }),
    { action: 'redirect', to: PARTNER_HOME },
  );
  assert.deepEqual(
    decidePartnerRoute({ pathname: '/login', hasSessionCookie: true, session: 'invalid' }),
    { action: 'next' },
  );
  assert.deepEqual(
    decidePartnerRoute({ pathname: '/login', hasSessionCookie: false, session: 'none' }),
    { action: 'next' },
  );
});

test('decidePartnerRoute: blocks marketplace, registration, KYC, OTP, admin, unrelated dashboard and unknown routes', () => {
  const blocked = [
    '/register',
    '/properties',
    '/verify-contact',
    '/dashboard/kyc',
    '/dashboard/admin',
    '/dashboard/admin/properties',
    '/dashboard/payments',
    '/dashboard/documents',
    '/dashboard/profile',
    '/dashboard/visits',
    '/for-agents',
    '/unknown-page',
  ];
  for (const pathname of blocked) {
    assert.equal(isPartnerAllowedPath(pathname), false, `${pathname} must not be allowed`);
    assert.deepEqual(
      decidePartnerRoute({ pathname, hasSessionCookie: false, session: 'none' }),
      { action: 'redirect', to: PARTNER_LOGIN },
    );
    assert.deepEqual(
      decidePartnerRoute({ pathname, hasSessionCookie: true, session: 'invalid' }),
      { action: 'redirect', to: PARTNER_HOME },
    );
  }

  // /dashboard always redirects to My Properties
  assert.deepEqual(
    decidePartnerRoute({ pathname: '/dashboard', hasSessionCookie: true, session: 'valid' }),
    { action: 'redirect', to: PARTNER_HOME },
  );
});

test('decidePartnerRoute: allows partner property paths only with cookie (server layout verifies live session) and preserves /api', () => {
  for (const allowed of [
    '/dashboard/properties',
    '/dashboard/properties/new',
    '/dashboard/properties/42',
    '/dashboard/properties/42/edit',
  ]) {
    assert.equal(isPartnerAllowedPath(allowed), true);
    assert.deepEqual(
      decidePartnerRoute({ pathname: allowed, hasSessionCookie: false, session: 'none' }),
      { action: 'redirect', to: `${PARTNER_LOGIN}?next=${encodeURIComponent(allowed)}` },
    );
    assert.deepEqual(
      decidePartnerRoute({ pathname: allowed, hasSessionCookie: true, session: 'invalid' }),
      { action: 'next' },
    );
  }
  assert.deepEqual(
    decidePartnerRoute({ pathname: '/api/auth/login', hasSessionCookie: false, session: 'none' }),
    { action: 'next' },
  );
});

test('sanitizePartnerNext prevents open redirects and redirects to unrelated marketplace/admin pages', () => {
  const malicious = [
    'https://evil.example/phish',
    '//evil.example/phish',
    '/\\evil.example',
    '/%2f%2fevil.example',
    '/dashboard/properties/../../admin',
    '/dashboard/admin',
    '/properties',
    '/verify-contact',
    '/dashboard/kyc',
    '/dashboard/properties\r\nSet-Cookie: a=b',
    '',
    undefined,
  ];
  for (const target of malicious) {
    assert.equal(sanitizePartnerNext(target), PARTNER_HOME);
  }
  assert.equal(sanitizePartnerNext('/dashboard/properties/new'), '/dashboard/properties/new');
  assert.equal(sanitizePartnerNext('/dashboard/properties/12/edit?tab=photos'), '/dashboard/properties/12/edit');
});

test('isPartnerSessionAuthorized requires backend PARTNER_ONBOARDING + authorized + directPrivateListing', () => {
  assert.equal(
    isPartnerSessionAuthorized({
      partnerOnboarding: { accessMode: 'PARTNER_ONBOARDING', authorized: true, directPrivateListing: true },
    }),
    true,
  );
  assert.equal(
    isPartnerSessionAuthorized({
      partnerOnboarding: { accessMode: 'FULL', authorized: true, directPrivateListing: false },
    }),
    false,
  );
  assert.equal(isPartnerSessionAuthorized(null), false);
});

test('finalListingAction, propertyStatusLabel, tabs and removalControls enforce partner UI rules and preserve FULL mode', () => {
  // Partner final action -> complete-private
  const partnerAction = finalListingAction(true, 99);
  assert.equal(partnerAction.endpoint, '/properties/99/complete-private');
  assert.equal(partnerAction.label, 'List Property');
  assert.equal(partnerAction.redirectTo, '/dashboard/properties?notice=listed');
  assert.equal(PARTNER_LISTED_NOTICE, 'Your property has been added to Odibrick.');

  // FULL mode final action -> submit
  const fullAction = finalListingAction(false, 99);
  assert.equal(fullAction.endpoint, '/properties/99/submit');
  assert.equal(fullAction.label, 'Submit for verification');

  // Status labels
  assert.equal(propertyStatusLabel('DRAFT', true), 'Draft');
  assert.equal(propertyStatusLabel('LISTED_PRIVATELY', true), 'Listed');
  assert.equal(propertyStatusLabel('ARCHIVED', true), 'Archived');
  assert.equal(propertyStatusLabel('ACTIVE', false), 'ACTIVE');

  // Tabs
  assert.deepEqual(
    PARTNER_STATUS_TABS.map(([k]) => k),
    ['', 'LISTED_PRIVATELY', 'DRAFT', 'ARCHIVED'],
  );
  assert.ok(FULL_STATUS_TABS.some(([k]) => k === 'PENDING_VERIFICATION'));

  // Archive-only vs unified remove
  const partnerRemoval = removalControls(true);
  assert.equal(partnerRemoval.mode, 'ARCHIVE_ONLY');
  assert.equal(partnerRemoval.buttonLabel, 'Archive');
  assert.equal(partnerRemoval.endpoint(55), '/properties/55/archive');
  assert.equal(partnerRemoval.showEligibilityCheck, false);

  const fullRemoval = removalControls(false);
  assert.equal(fullRemoval.mode, 'UNIFIED_REMOVE');
  assert.equal(fullRemoval.buttonLabel, 'Remove');
  assert.equal(fullRemoval.endpoint(55), '/properties/55/remove');
});

test('resolveWebAccessMode validates FULL and PARTNER_ONBOARDING and fails closed', () => {
  assert.equal(resolveWebAccessMode('', false), 'FULL');
  assert.equal(resolveWebAccessMode('PARTNER_ONBOARDING', true), 'PARTNER_ONBOARDING');
  assert.throws(() => resolveWebAccessMode('INVALID', false), /Invalid APP_ACCESS_MODE/);
  assert.throws(() => resolveWebAccessMode('', true), /must be explicitly set/);
});

test('Sign-in page, dashboard layout, robots and sitemap enforce partner restrictions while preserving FULL mode', () => {
  const webRoot = path.resolve(process.cwd(), 'apps/web');
  const loginForm = fs.readFileSync(path.join(webRoot, 'app/login/login-form.tsx'), 'utf8');
  assert.match(loginForm, /partnerMode \? null : <GoogleAuthButton/);
  assert.match(loginForm, /Contact the Odibrick team for account or password assistance\./);
  assert.match(loginForm, /router\.push\(next \?\? PARTNER_HOME\)/);

  const dashboardLayout = fs.readFileSync(path.join(webRoot, 'app/dashboard/layout.tsx'), 'utf8');
  assert.match(dashboardLayout, /if \(!me \|\| !isPartnerSessionAuthorized\(me\)\) redirect\(PARTNER_LOGIN\)/);
  assert.match(dashboardLayout, /<PartnerNav \/>/);
  assert.match(dashboardLayout, /<SignOutButton redirectTo=\{PARTNER_LOGIN\} \/>/);

  const robots = fs.readFileSync(path.join(webRoot, 'app/robots.ts'), 'utf8');
  assert.match(robots, /if \(partnerPortal\)/);
  assert.match(robots, /disallow: '\/'/);

  const sitemap = fs.readFileSync(path.join(webRoot, 'app/sitemap.ts'), 'utf8');
  assert.match(sitemap, /=== 'PARTNER_ONBOARDING'\) return \[\]/);
});

test('Phase 9A: isPartnerPublicOnboardingEnabled fails closed by default and only enables on true/1', () => {
  assert.equal(isPartnerPublicOnboardingEnabled(''), false);
  assert.equal(isPartnerPublicOnboardingEnabled('false'), false);
  assert.equal(isPartnerPublicOnboardingEnabled('0'), false);
  assert.equal(isPartnerPublicOnboardingEnabled('yes'), false);
  assert.equal(isPartnerPublicOnboardingEnabled('invalid'), false);
  assert.equal(isPartnerPublicOnboardingEnabled('true'), true);
  assert.equal(isPartnerPublicOnboardingEnabled('TRUE'), true);
  assert.equal(isPartnerPublicOnboardingEnabled('1'), true);
});

test('Phase 9A: public onboarding routes are blocked when flag is disabled and allowed when enabled (without opening marketplace/register/admin)', () => {
  const onboardingPaths = ['/', '/agent', '/builder', '/agent/apply', '/builder/apply'];
  for (const p of onboardingPaths) {
    assert.equal(isPartnerPublicOnboardingPath(p), true);
    // Disabled (default fail-closed): redirects to /login when unauthenticated
    assert.deepEqual(
      decidePartnerRoute({ pathname: p, hasSessionCookie: false, session: 'none', publicOnboardingEnabled: false }),
      { action: 'redirect', to: PARTNER_LOGIN },
    );
    // Enabled: serves public onboarding page
    assert.deepEqual(
      decidePartnerRoute({ pathname: p, hasSessionCookie: false, session: 'none', publicOnboardingEnabled: true }),
      { action: 'next' },
    );
  }
  assert.equal(needsSessionCheck('/', false), true);
  assert.equal(needsSessionCheck('/', true), false);
  assert.equal(needsSessionCheck('/login', true), true);

  // Marketplace, generic register, OTP, KYC, and admin MUST stay blocked even when public onboarding is enabled
  for (const blocked of ['/properties', '/register', '/verify-contact', '/dashboard/kyc', '/dashboard/admin']) {
    assert.equal(isPartnerPublicOnboardingPath(blocked), false);
    assert.deepEqual(
      decidePartnerRoute({ pathname: blocked, hasSessionCookie: false, session: 'none', publicOnboardingEnabled: true }),
      { action: 'redirect', to: PARTNER_LOGIN },
    );
  }
});

test('Phase 9A: landing pages and KYC wizard contain no prohibited claims and disable live submission', () => {
  const webRoot = path.resolve(process.cwd(), 'apps/web');
  const landing = fs.readFileSync(path.join(webRoot, 'components/partner-onboarding/partner-landing-view.tsx'), 'utf8');
  const programme = fs.readFileSync(path.join(webRoot, 'components/partner-onboarding/partner-programme-landing.tsx'), 'utf8');
  const wizard = fs.readFileSync(path.join(webRoot, 'components/partner-onboarding/partner-kyc-wizard.tsx'), 'utf8');

  for (const forbidden of [/Open my (?:agent |builder )?account/i, /Achievers Club/i, /OdiStay/i, /Student Referrer/i, /\[YOUR PRICE\]/i, /WhatsApp/i]) {
    assert.doesNotMatch(landing, forbidden);
    assert.doesNotMatch(programme, forbidden);
  }
  assert.match(landing, /Apply as Agent/);
  assert.match(landing, /Apply as Builder/);
  assert.match(wizard, /Submit Partner Application/);
  // Technical provider badges removed from ordinary applicant OTP UI while preserving consent disclosure
  assert.doesNotMatch(wizard, /providerBadge=/);
  assert.match(wizard, /Google Firebase Phone/);
  assert.match(wizard, /\/api\/partner-onboarding\/applications\/submit/);
});
