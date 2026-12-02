import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const newPropertyPagePath = path.resolve(
  process.cwd(),
  'apps/web/app/dashboard/properties/new/page.tsx',
);
const dashboardLayoutPath = path.resolve(
  process.cwd(),
  'apps/web/app/dashboard/layout.tsx',
);
const webAccessModePath = path.resolve(
  process.cwd(),
  'apps/web/lib/access-mode.ts',
);

test('NewPropertyPage honors backend-evaluated partnerOnboarding.canBypassKycForListing while preserving FULL-mode KYC redirect', () => {
  const source = fs.readFileSync(newPropertyPagePath, 'utf8');
  assert.match(source, /partnerOnboarding\?\.canBypassKycForListing === true/);
  assert.match(
    source,
    /if \(!isManagement && profile\.kyc\?\.status !== 'VERIFIED' && !partnerOnboardingKycExempt\)/,
  );
  assert.match(source, /redirect\('\/dashboard\/kyc\?reason=listing'\)/);
});

test('DashboardLayout hides contact verification banner only when backend grants canBypassContactOtpForListing', () => {
  const source = fs.readFileSync(dashboardLayoutPath, 'utf8');
  assert.match(source, /me\.partnerOnboarding\?\.canBypassContactOtpForListing === true/);
  assert.match(source, /!partnerContactOtpExempt &&/);
});

test('Web access-mode helper validates FULL and PARTNER_ONBOARDING and fails closed on invalid values', () => {
  const source = fs.readFileSync(webAccessModePath, 'utf8');
  assert.match(source, /'FULL', 'PARTNER_ONBOARDING'/);
  assert.match(source, /Invalid APP_ACCESS_MODE/);
  assert.match(source, /APP_ACCESS_MODE_REQUIRED/);
});
