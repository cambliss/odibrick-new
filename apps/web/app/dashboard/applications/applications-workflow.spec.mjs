import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const webRoot = path.resolve(process.cwd(), 'apps/web');
const readWeb = (rel) => fs.readFileSync(path.join(webRoot, rel), 'utf8');

test('applications page is management-aware, fixes KYC/slug/tenancy fields, and supports applicationId deep-linking', () => {
  const pageSrc = readWeb('app/dashboard/applications/page.tsx');

  // Role-aware management routing
  assert.match(pageSrc, /serverApiOrNull<Me>\('\/auth\/me'\)/);
  assert.match(pageSrc, /roles\.includes\('SUPER_ADMIN'\)\s*\|\|\s*roles\.includes\('ADMIN'\)/);
  assert.match(pageSrc, /\/admin\/applications/);

  // Tenant and provider endpoints preserved for non-management users
  assert.match(pageSrc, /\/applications\/received/);
  assert.match(pageSrc, /\/applications\/mine/);

  // Field contract fixes: KYC status, property slug/title, tenancy_id
  assert.match(pageSrc, /tenant_kyc_status\s*\?\?\s*application\.tenant_kyc/);
  assert.match(pageSrc, /property_slug\s*\?\?\s*application\.slug/);
  assert.match(pageSrc, /property_title\s*\?\?\s*application\.title/);
  assert.doesNotMatch(pageSrc, /href=\{`\/\$\{application\.property_slug\}`\}/);

  // Deep-link filtering and highlighting
  assert.match(pageSrc, /resolvedParams\.applicationId/);
  assert.match(pageSrc, /targetApplicationId/);
  assert.match(pageSrc, /TenantApplicationActions/);
});

test('ApplicationDecision sends note (not reason) and accurately warns about auto-rejecting competing applications', () => {
  const decisionSrc = readWeb('app/dashboard/applications/application-decision.tsx');

  assert.match(decisionSrc, /JSON\.stringify\(\{\s*decision,\s*note:/);
  assert.doesNotMatch(decisionSrc, /JSON\.stringify\(\{\s*decision,\s*reason:/);
  assert.match(decisionSrc, /automatically rejects all other pending applications/i);
  assert.doesNotMatch(decisionSrc, /other applicants are not rejected automatically/i);
});

test('TenantApplicationActions supports pre-decision editing and withdrawal', () => {
  const actionsSrc = readWeb('app/dashboard/applications/tenant-application-actions.tsx');

  assert.match(actionsSrc, /PATCH/);
  assert.match(actionsSrc, /\/applications\/\$\{applicationId\}/);
  assert.match(actionsSrc, /\/applications\/\$\{applicationId\}\/withdraw/);
  assert.match(actionsSrc, /Asia\/Kolkata/);
});

test('Visits UI deep-links View Application to /dashboard/applications?applicationId=<id>', () => {
  const visitsSrc = readWeb('app/dashboard/visits/visits-client.tsx');
  const adminVisitsSrc = readWeb('app/dashboard/admin/visits/admin-visits-client.tsx');

  assert.match(visitsSrc, /href=\{`\/dashboard\/applications\?applicationId=\$\{v\.application\.id\}`\}/);
  assert.doesNotMatch(visitsSrc, /href="\/dashboard\/applications"\s+className=[^>]*>\s*View Application/);
  assert.match(adminVisitsSrc, /href=\{`\/dashboard\/applications\?applicationId=\$\{v\.application\.id\}`\}/);
});
