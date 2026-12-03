import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  FULL_MAX_PHOTO_BYTES,
  PARTNER_MAX_PHOTO_BYTES,
  computeScaledDimensions,
  formatUploadErrorMessage,
  getPhotoUploadLimitBytes,
  getPhotoUploadLimitLabel,
  preparePhotoForUpload,
  validatePhotoFileFormat,
} from './partner-photo-upload.ts';
import { isBlockedPartnerImageOptimizerPath } from './partner-routes.ts';

test('partner photo upload limits: 4 MiB in PARTNER_ONBOARDING, 10 MiB preserved in FULL', () => {
  assert.equal(PARTNER_MAX_PHOTO_BYTES, 4 * 1024 * 1024);
  assert.equal(FULL_MAX_PHOTO_BYTES, 10 * 1024 * 1024);
  assert.equal(getPhotoUploadLimitBytes(true), 4 * 1024 * 1024);
  assert.equal(getPhotoUploadLimitBytes(false), 10 * 1024 * 1024);
  assert.equal(getPhotoUploadLimitLabel(true), '4 MB');
  assert.equal(getPhotoUploadLimitLabel(false), '10 MB');
});

test('validatePhotoFileFormat rejects SVG, executables, and unsupported formats while allowing valid photo types', () => {
  assert.equal(validatePhotoFileFormat({ name: 'living.jpg', type: 'image/jpeg' }), null);
  assert.equal(validatePhotoFileFormat({ name: 'kitchen.png', type: 'image/png' }), null);
  assert.equal(validatePhotoFileFormat({ name: 'balcony.webp', type: 'image/webp' }), null);
  assert.match(validatePhotoFileFormat({ name: 'xss.svg', type: 'image/svg+xml' }) ?? '', /cannot be uploaded/i);
  assert.match(validatePhotoFileFormat({ name: 'payload.exe', type: 'application/octet-stream' }) ?? '', /cannot be uploaded/i);
  assert.match(validatePhotoFileFormat({ name: 'fake.png', type: 'image/svg+xml' }) ?? '', /cannot be uploaded/i);
});

test('preparePhotoForUpload accepts exact 4 MiB boundary and rejects 4 MiB + 1 byte cleanly when browser canvas is unavailable', async () => {
  const exact4MiB = new File([new Uint8Array(PARTNER_MAX_PHOTO_BYTES)], 'exact-4mb.png', { type: 'image/png' });
  const okRes = await preparePhotoForUpload(exact4MiB, { partnerMode: true });
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.compressed, false);
    assert.equal(okRes.file.size, PARTNER_MAX_PHOTO_BYTES);
  }

  const over4MiB = new File([new Uint8Array(PARTNER_MAX_PHOTO_BYTES + 1)], 'over-4mb.png', { type: 'image/png' });
  const failRes = await preparePhotoForUpload(over4MiB, { partnerMode: true });
  assert.equal(failRes.ok, false);
  if (!failRes.ok) {
    assert.match(failRes.error, /4 MB/i);
  }

  // FULL mode still allows up to 10 MiB untouched
  const fullModeRes = await preparePhotoForUpload(over4MiB, { partnerMode: false });
  assert.equal(fullModeRes.ok, true);
});

test('computeScaledDimensions preserves aspect ratio and formatUploadErrorMessage handles 413 and 503/504 gracefully', () => {
  assert.deepEqual(computeScaledDimensions(4000, 3000, 2000), { width: 2000, height: 1500 });
  assert.deepEqual(computeScaledDimensions(1200, 800, 2000), { width: 1200, height: 800 });
  assert.match(formatUploadErrorMessage({ status: 413 }, 'big.jpg', true), /maximum 4 MB/i);
  assert.match(formatUploadErrorMessage({ status: 503 }, 'cold.jpg', true), /temporarily waking up/i);
});

test('isBlockedPartnerImageOptimizerPath blocks /_next/image, /.netlify/images, /_ipx and encoded variants (FINDING-3)', () => {
  assert.equal(isBlockedPartnerImageOptimizerPath('/_next/image'), true);
  assert.equal(isBlockedPartnerImageOptimizerPath('/_next/image/extra'), true);
  assert.equal(isBlockedPartnerImageOptimizerPath('/.netlify/images'), true);
  assert.equal(isBlockedPartnerImageOptimizerPath('/.netlify/images/foo'), true);
  assert.equal(isBlockedPartnerImageOptimizerPath('/_ipx/w_640/api/storage/private-properties/1/a.png'), true);
  assert.equal(isBlockedPartnerImageOptimizerPath('/%5fnext/image'), true);
  assert.equal(isBlockedPartnerImageOptimizerPath('/%2enetlify/images'), true);
  assert.equal(isBlockedPartnerImageOptimizerPath('/api/storage/private-properties/1/2026-12/a.png'), false);
  assert.equal(isBlockedPartnerImageOptimizerPath('/dashboard/properties'), false);

  const mwSrc = fs.readFileSync('apps/web/middleware.ts', 'utf8');
  assert.match(mwSrc, /isBlockedPartnerImageOptimizerPath/);
  assert.match(mwSrc, /\/_next\/image\/:path\*/);
  assert.match(mwSrc, /\/\.netlify\/images\/:path\*/);

  const nextCfg = fs.readFileSync('apps/web/next.config.mjs', 'utf8');
  assert.match(nextCfg, /unoptimized:\s*true/);
  assert.match(nextCfg, /Netlify-CDN-Cache-Control/);
});
