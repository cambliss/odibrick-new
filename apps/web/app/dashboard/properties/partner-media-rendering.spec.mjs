import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const propsRoot = path.resolve(process.cwd(), 'apps/web/app/dashboard/properties');

test('All partner property views render images via same-origin <img> /api/storage/ and never route through next/image', () => {
  const files = [
    'properties-list-client.tsx',
    'new/listing-wizard.tsx',
    '[id]/property-edit-client.tsx',
    '[id]/edit/property-edit-form.tsx',
  ];

  for (const rel of files) {
    const content = fs.readFileSync(path.join(propsRoot, rel), 'utf8');
    assert.equal(
      /from ['"]next\/image['"]/.test(content),
      false,
      `${rel} must not use next/image for protected partner photographs`,
    );
  }

  for (const rel of ['new/listing-wizard.tsx', '[id]/property-edit-client.tsx', '[id]/edit/property-edit-form.tsx']) {
    const content = fs.readFileSync(path.join(propsRoot, rel), 'utf8');
    assert.match(content, /\/api\/storage\//, `${rel} must load photos through same-origin /api/storage/`);
    assert.match(content, /<img\b/, `${rel} must render native <img> so session cookies are forwarded`);
  }
});

test('Archived properties hide Edit Property controls in partner mode', () => {
  const listClient = fs.readFileSync(path.join(propsRoot, 'properties-list-client.tsx'), 'utf8');
  assert.match(listClient, /!\(partnerMode && listing\.status === 'ARCHIVED'\)/);

  const editClient = fs.readFileSync(path.join(propsRoot, '[id]/property-edit-client.tsx'), 'utf8');
  assert.match(editClient, /!\(partnerMode && property\.status === 'ARCHIVED'\)/);
});
