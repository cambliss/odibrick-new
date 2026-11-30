import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const actionsPath = path.resolve(__dirname, '../../india/[...slug]/property-actions.tsx');
const visitsClientPath = path.join(__dirname, 'visits-client.tsx');
const visitsPagePath = path.join(__dirname, 'page.tsx');
const adminVisitsClientPath = path.resolve(__dirname, '../admin/visits/admin-visits-client.tsx');

test('PropertyActions adds Schedule a visit posting to /customer/visits without altering enquiry or application flows', () => {
  const src = fs.readFileSync(actionsPath, 'utf8');

  assert.match(src, /Schedule a visit/);
  assert.match(src, /!isOwnListing/);
  assert.match(src, /api\('\/customer\/visits'/);
  assert.match(src, /scheduledStart:\s*parsed\.toISOString\(\)/);
  assert.match(src, /IN_PERSON/);
  assert.match(src, /VIDEO_TOUR/);
  assert.match(src, /setDoneHref\('\/dashboard\/visits'\)/);
  assert.match(src, /if \(busy\) return;/);

  // Existing enquiry and application endpoints preserved
  assert.match(src, /\/enquiries/);
  assert.match(src, /\/applications/);
});

test('VisitsPage passes authenticated user roles to VisitsClient', () => {
  const src = fs.readFileSync(visitsPagePath, 'utf8');
  assert.match(src, /serverApiOrNull<Me>\('\/auth\/me'\)/);
  assert.match(src, /<VisitsClient userRoles=\{roles\} \/>/);
});

test('VisitsClient uses api() client, removes /marketplace/my-visits, and enforces role-specific routing and actions', () => {
  const src = fs.readFileSync(visitsClientPath, 'utf8');

  // Uses shared api() client, never raw fetch('/api/...') or nonexistent /marketplace/my-visits
  assert.match(src, /import \{ api, ApiError \} from '@\/lib\/api';/);
  assert.doesNotMatch(src, /fetch\(['"]\/api\//);
  assert.doesNotMatch(src, /\/marketplace\/my-visits/);

  // Role-specific endpoints (SUPER_ADMIN/ADMIN -> /admin/visits, provider -> /provider/visits, tenant -> /customer/visits)
  assert.match(src, /const ADMIN_ROLES = new Set\(\['SUPER_ADMIN', 'ADMIN'\]\);/);
  assert.match(src, /isAdminView[\s\S]*?'\/admin\/visits'[\s\S]*?isProviderView[\s\S]*?'\/provider\/visits'[\s\S]*?'\/customer\/visits'/);
  assert.match(src, /href="\/dashboard\/admin\/visits"/);
  assert.match(src, /const basePath = isProviderView \? `\/provider\/visits\/\$\{selectedVisit\.id\}` : `\/customer\/visits\/\$\{selectedVisit\.id\}`;/);

  // Multi-role support
  assert.match(src, /const isMultiRole = !hasAdminRole && hasProviderRole && hasTenantRole;/);

  // Distinct loadError vs empty state
  assert.match(src, /loadError \? \(/);
  assert.match(src, /Could not load property visits/);

  // Provider-only actions gated behind isProviderView
  assert.match(src, /isProviderView && modalType === 'COMPLETE'/);
  assert.match(src, /isProviderView && modalType === 'NO_SHOW'/);
  assert.match(src, /isProviderView && modalType === 'CONVERT'/);

  // Tenant can only confirm PROPOSED visits
  assert.match(src, /isProposed && \([\s\S]*?Confirm Proposed Time/);
});

test('AdminVisitsClient uses api() client, fixes Visit -> App label, displays IST, and sends UTC ISO on reschedule override', () => {
  const src = fs.readFileSync(adminVisitsClientPath, 'utf8');

  assert.match(src, /import \{ api, ApiError \} from '@\/lib\/api';/);
  assert.doesNotMatch(src, /fetch\(['"`]\/api\//);
  assert.match(src, /Visit → App/);
  assert.doesNotMatch(src, /\$\\rightarrow\$/);
  assert.match(src, /timeZone: v\.timezone \|\| 'Asia\/Kolkata'/);
  assert.match(src, /scheduledStartIso = parsed\.toISOString\(\)/);
});
