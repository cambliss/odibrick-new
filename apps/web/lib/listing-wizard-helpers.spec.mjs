import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  WIZARD_PROPERTY_TYPES,
  applyPropertyTypeSelection,
  applyPurposeSelection,
  buildWizardPayload,
  deriveListingPurpose,
  evaluateDraftResumeStatus,
  mapPropertyToWizardDraft,
} from './listing-wizard-helpers.ts';
import {
  PARTNER_CITY_OPTIONS,
  isAllowedPartnerCity,
  normalizePartnerCity,
} from './partner-cities.ts';

test('partner-cities: accepts Bengaluru & Bhubaneswar (with aliases) and rejects unsupported cities', () => {
  assert.deepEqual(
    PARTNER_CITY_OPTIONS.map((c) => c.city),
    ['Bengaluru', 'Bhubaneswar'],
  );
  assert.equal(normalizePartnerCity('Bengaluru'), 'Bengaluru');
  assert.equal(normalizePartnerCity('Bangalore'), 'Bengaluru');
  assert.equal(normalizePartnerCity('BLR'), 'Bengaluru');
  assert.equal(normalizePartnerCity('Bhubaneswar'), 'Bhubaneswar');
  assert.equal(normalizePartnerCity('Bhubaneshwar'), 'Bhubaneswar');
  assert.equal(normalizePartnerCity('BBSR'), 'Bhubaneswar');
  assert.equal(isAllowedPartnerCity('Hyderabad'), false);
  assert.equal(isAllowedPartnerCity('Mumbai'), false);
  assert.equal(normalizePartnerCity('Pune'), null);
});

test('listing-wizard-helpers: RENT, SALE, and PG / Co-living produce valid backend payloads', () => {
  const rentDraft = applyPurposeSelection({ propertyType: 'APARTMENT', rentAmount: 32000 }, 'RENT');
  const rentPayload = buildWizardPayload(rentDraft, 2);
  assert.equal(rentPayload.listingType, 'RENT');
  assert.equal(rentPayload.propertyType, 'APARTMENT');
  assert.equal(rentPayload.rentAmount, 32000);
  assert.equal(deriveListingPurpose(rentDraft), 'RENT');

  const saleDraft = applyPurposeSelection({ propertyType: 'VILLA', salePrice: 12500000 }, 'SALE');
  const salePayload = buildWizardPayload(saleDraft, 2);
  assert.equal(salePayload.listingType, 'SALE');
  assert.equal(salePayload.propertyType, 'VILLA');
  assert.equal(salePayload.salePrice, 12500000);
  assert.equal(deriveListingPurpose(saleDraft), 'SALE');

  // PG / Co-living maps to listingType='RENT' + propertyType='PG' (never listingType='PG')
  const pgDraft = applyPurposeSelection({ propertyType: 'APARTMENT', rentAmount: 12000 }, 'PG');
  const pgPayload = buildWizardPayload(pgDraft, 2);
  assert.equal(pgPayload.listingType, 'RENT');
  assert.equal(pgPayload.propertyType, 'PG');
  assert.equal(pgPayload.rentAmount, 12000);
  assert.equal(deriveListingPurpose(pgDraft), 'PG');
});

test('listing-wizard-helpers: invalid COMMERCIAL enum is removed and replaced with OFFICE, SHOP, WAREHOUSE', () => {
  const codes = WIZARD_PROPERTY_TYPES.map(([code]) => code);
  assert.equal(codes.includes('COMMERCIAL'), false);
  assert.equal(codes.includes('OFFICE'), true);
  assert.equal(codes.includes('SHOP'), true);
  assert.equal(codes.includes('WAREHOUSE'), true);
  assert.equal(codes.includes('PG'), true);

  // Legacy COMMERCIAL value is safely normalized to OFFICE
  const legacyFixed = applyPropertyTypeSelection({ listingType: 'RENT' }, 'COMMERCIAL');
  assert.equal(legacyFixed.propertyType, 'OFFICE');
  assert.equal(buildWizardPayload({ listingType: 'RENT', propertyType: 'COMMERCIAL' }).propertyType, 'OFFICE');
});

test('listing-wizard-helpers: draft resume maps persisted fields and evaluates status eligibility safely', () => {
  const persisted = {
    id: 55,
    publicId: '01JPROP55',
    slug: 'bengaluru-pg-55',
    status: 'DRAFT',
    listingType: 'RENT',
    propertyType: 'PG',
    title: 'Co-living Studio in Koramangala',
    addressLine1: '80 Feet Road',
    locality: 'Koramangala',
    city: 'Bengaluru',
    state: 'Karnataka',
    pincode: '560034',
    rentAmount: 14500,
    availableFrom: '2026-12-15T00:00:00.000Z',
    amenityCodes: ['LIFT', 'CCTV'],
    wizardStep: 6,
  };

  const { draft, initialStep } = mapPropertyToWizardDraft(persisted);
  assert.equal(draft.listingType, 'RENT');
  assert.equal(draft.propertyType, 'PG');
  assert.equal(deriveListingPurpose(draft), 'PG');
  assert.equal(draft.city, 'Bengaluru');
  assert.equal(draft.rentAmount, 14500);
  assert.equal(draft.availableFrom, '2026-12-15');
  assert.deepEqual(draft.amenities, ['LIFT', 'CCTV']);
  assert.equal(initialStep, 5); // 1-based step 6 -> 0-based index 5

  // Payload strips non-DTO response keys so PATCH succeeds cleanly
  const patchPayload = buildWizardPayload(draft, 6);
  assert.equal('id' in patchPayload, false);
  assert.equal('slug' in patchPayload, false);
  assert.equal('status' in patchPayload, false);

  assert.equal(evaluateDraftResumeStatus('DRAFT'), 'RESUME');
  assert.equal(evaluateDraftResumeStatus('LISTED_PRIVATELY'), 'REDIRECT_EDIT');
  assert.equal(evaluateDraftResumeStatus('ACTIVE'), 'REDIRECT_EDIT');
  assert.equal(evaluateDraftResumeStatus('ARCHIVED'), 'INELIGIBLE');
  assert.equal(evaluateDraftResumeStatus('RENTED'), 'INELIGIBLE');
});

test('wizard & new page wire ?id= draft resume via /properties/mine/:id and PATCH without creating duplicates', () => {
  const webRoot = path.resolve(process.cwd(), 'apps/web');
  const newPage = fs.readFileSync(path.join(webRoot, 'app/dashboard/properties/new/page.tsx'), 'utf8');
  assert.match(newPage, /searchParams:\s*Promise<\{\s*id\?: string\s*\}>/);
  assert.match(newPage, /\/properties\/mine\/\$\{propertyId\}/);
  assert.match(newPage, /propertyId=\{resumed\.propertyId\}/);

  const wizard = fs.readFileSync(path.join(webRoot, 'app/dashboard/properties/new/listing-wizard.tsx'), 'utf8');
  assert.match(wizard, /const \[id, setId\] = useState<number \| undefined>\(propertyId\)/);
  assert.match(wizard, /id\s*\?\s*await api<\{ id: number \}>\(`\/properties\/\$\{id\}`/);
  assert.match(wizard, /PARTNER_CITY_OPTIONS/);
  assert.equal(wizard.includes("['COMMERCIAL', 'Commercial']"), false);
});
