/**
 * Pure listing wizard state & payload helpers (Phase 8D.1).
 * Zero framework imports so node:test executes these directly.
 */

export type ListingPurpose = 'RENT' | 'SALE' | 'PG';
export type BackendListingType = 'RENT' | 'SALE';

export const WIZARD_PURPOSE_OPTIONS: ReadonlyArray<readonly [ListingPurpose, string]> = [
  ['RENT', 'To rent out'],
  ['SALE', 'To sell'],
  ['PG', 'PG / Co-living'],
] as const;

/**
 * Valid backend properties.property_type enum values.
 * Replaces legacy invalid 'COMMERCIAL' with OFFICE, SHOP and WAREHOUSE,
 * and includes PG for PG / Co-living.
 */
export const WIZARD_PROPERTY_TYPES: ReadonlyArray<readonly [string, string]> = [
  ['APARTMENT', 'Apartment'],
  ['INDEPENDENT_HOUSE', 'Independent house'],
  ['VILLA', 'Villa'],
  ['STUDIO', 'Studio'],
  ['PENTHOUSE', 'Penthouse'],
  ['PLOT', 'Plot'],
  ['OFFICE', 'Office'],
  ['SHOP', 'Shop'],
  ['WAREHOUSE', 'Warehouse'],
  ['PG', 'PG / Co-living'],
] as const;

const VALID_PROPERTY_TYPE_SET = new Set<string>(WIZARD_PROPERTY_TYPES.map(([code]) => code));

export type WizardDraft = Record<string, any>;

/** Derives UI purpose (RENT | SALE | PG) from persisted listingType + propertyType. */
export function deriveListingPurpose(draft: {
  listingType?: string;
  propertyType?: string;
}): ListingPurpose {
  if (draft.propertyType === 'PG') return 'PG';
  if (draft.listingType === 'SALE') return 'SALE';
  return 'RENT';
}

/**
 * Maps UI purpose selection onto coherent backend fields without requiring a DB migration:
 * - RENT -> listingType='RENT' (resets propertyType from PG to APARTMENT if needed)
 * - SALE -> listingType='SALE' (resets propertyType from PG to APARTMENT if needed)
 * - PG   -> listingType='RENT', propertyType='PG'
 */
export function applyPurposeSelection(draft: WizardDraft, purpose: ListingPurpose): WizardDraft {
  if (purpose === 'PG') {
    return {
      ...draft,
      listingType: 'RENT',
      propertyType: 'PG',
    };
  }
  return {
    ...draft,
    listingType: purpose,
    propertyType: draft.propertyType === 'PG' ? 'APARTMENT' : (draft.propertyType || 'APARTMENT'),
  };
}

/**
 * Maps Step 2 propertyType selection consistently:
 * - Selecting PG sets listingType='RENT'.
 * - Legacy invalid 'COMMERCIAL' is normalized to 'OFFICE'.
 */
export function applyPropertyTypeSelection(draft: WizardDraft, propertyType: string): WizardDraft {
  const normalized = propertyType === 'COMMERCIAL' ? 'OFFICE' : propertyType;
  if (normalized === 'PG') {
    return { ...draft, listingType: 'RENT', propertyType: 'PG' };
  }
  return { ...draft, propertyType: normalized };
}

function cleanNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? num : undefined;
}

/**
 * Builds a clean CreatePropertyDto / UpdatePropertyDto payload from wizard state.
 * Guarantees:
 * - listingType is strictly 'RENT' | 'SALE' (never 'PG').
 * - propertyType is a valid backend enum (never 'COMMERCIAL').
 * - No non-whitelisted response fields (id, slug, status, images, etc.) leak into PATCH/POST.
 */
export function buildWizardPayload(
  draft: WizardDraft,
  wizardStep?: number,
): Record<string, unknown> {
  let listingType: BackendListingType = draft.listingType === 'SALE' ? 'SALE' : 'RENT';
  let propertyType: string = draft.propertyType || 'APARTMENT';

  if (draft.listingType === 'PG') {
    listingType = 'RENT';
    propertyType = 'PG';
  }
  if (propertyType === 'COMMERCIAL') {
    propertyType = 'OFFICE';
  }
  if (!VALID_PROPERTY_TYPE_SET.has(propertyType)) {
    propertyType = 'APARTMENT';
  }
  if (propertyType === 'PG') {
    listingType = 'RENT';
  }

  const raw: Record<string, unknown> = {
    listingType,
    propertyType,
    title: typeof draft.title === 'string' ? draft.title : undefined,
    addressLine1: typeof draft.addressLine1 === 'string' ? draft.addressLine1 : undefined,
    addressLine2: typeof draft.addressLine2 === 'string' ? draft.addressLine2 : undefined,
    locality: typeof draft.locality === 'string' ? draft.locality : undefined,
    city: typeof draft.city === 'string' ? draft.city : undefined,
    state: typeof draft.state === 'string' ? draft.state : undefined,
    pincode: typeof draft.pincode === 'string' ? draft.pincode : undefined,
    bedrooms: cleanNumber(draft.bedrooms),
    bathrooms: cleanNumber(draft.bathrooms),
    balconies: cleanNumber(draft.balconies),
    floorNumber: cleanNumber(draft.floorNumber),
    totalFloors: cleanNumber(draft.totalFloors),
    carpetAreaSqft: cleanNumber(draft.carpetAreaSqft),
    builtupAreaSqft: cleanNumber(draft.builtupAreaSqft),
    furnishing: typeof draft.furnishing === 'string' && draft.furnishing ? draft.furnishing : undefined,
    facing: typeof draft.facing === 'string' && draft.facing ? draft.facing : undefined,
    ageYears: cleanNumber(draft.ageYears),
    parkingCovered: cleanNumber(draft.parkingCovered),
    parkingOpen: cleanNumber(draft.parkingOpen),
    rentAmount: listingType === 'RENT' ? cleanNumber(draft.rentAmount) : undefined,
    salePrice: listingType === 'SALE' ? cleanNumber(draft.salePrice) : undefined,
    securityDeposit: listingType === 'RENT' ? cleanNumber(draft.securityDeposit) : undefined,
    maintenanceAmount: cleanNumber(draft.maintenanceAmount),
    maintenancePeriod:
      typeof draft.maintenancePeriod === 'string' && draft.maintenancePeriod
        ? draft.maintenancePeriod
        : undefined,
    lockInMonths: listingType === 'RENT' ? cleanNumber(draft.lockInMonths) : undefined,
    noticePeriodDays: listingType === 'RENT' ? cleanNumber(draft.noticePeriodDays) : undefined,
    availableFrom:
      typeof draft.availableFrom === 'string' && draft.availableFrom ? draft.availableFrom : undefined,
    preferredTenants: Array.isArray(draft.preferredTenants) ? draft.preferredTenants : undefined,
    petsAllowed: typeof draft.petsAllowed === 'boolean' ? draft.petsAllowed : undefined,
    description: typeof draft.description === 'string' ? draft.description : undefined,
    houseRules: typeof draft.houseRules === 'string' ? draft.houseRules : undefined,
    amenities: Array.isArray(draft.amenities) ? draft.amenities : undefined,
    wizardStep: wizardStep !== undefined ? Math.max(1, Math.min(10, wizardStep)) : cleanNumber(draft.wizardStep),
  };

  return Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined));
}

/**
 * Maps a persisted GET /properties/mine/:id record into initial ListingWizard draft state.
 */
export function mapPropertyToWizardDraft(property: Record<string, any>): {
  draft: WizardDraft;
  initialStep: number;
} {
  const rawType = property.propertyType === 'COMMERCIAL' ? 'OFFICE' : (property.propertyType || 'APARTMENT');
  const listingType: BackendListingType =
    rawType === 'PG' ? 'RENT' : property.listingType === 'SALE' ? 'SALE' : 'RENT';

  const availableFrom =
    typeof property.availableFrom === 'string' && property.availableFrom.length >= 10
      ? property.availableFrom.slice(0, 10)
      : '';

  const draft: WizardDraft = {
    listingType,
    propertyType: rawType,
    title: property.title ?? '',
    addressLine1: property.addressLine1 ?? '',
    addressLine2: property.addressLine2 ?? '',
    locality: property.locality ?? '',
    city: property.city ?? '',
    state: property.state ?? '',
    pincode: property.pincode ?? '',
    bedrooms: property.bedrooms ?? 2,
    bathrooms: property.bathrooms ?? 2,
    balconies: property.balconies ?? 1,
    floorNumber: property.floorNumber ?? undefined,
    totalFloors: property.totalFloors ?? undefined,
    carpetAreaSqft: property.carpetAreaSqft ?? undefined,
    builtupAreaSqft: property.builtupAreaSqft ?? undefined,
    furnishing: property.furnishing ?? 'SEMI_FURNISHED',
    facing: property.facing ?? '',
    ageYears: property.ageYears ?? undefined,
    parkingCovered: property.parkingCovered ?? 0,
    parkingOpen: property.parkingOpen ?? 0,
    rentAmount: property.rentAmount ?? undefined,
    salePrice: property.salePrice ?? undefined,
    securityDeposit: property.securityDeposit ?? undefined,
    maintenanceAmount: property.maintenanceAmount ?? undefined,
    maintenancePeriod: property.maintenancePeriod ?? 'MONTHLY',
    lockInMonths: property.lockInMonths ?? undefined,
    noticePeriodDays: property.noticePeriodDays ?? undefined,
    availableFrom,
    preferredTenants: Array.isArray(property.preferredTenants)
      ? property.preferredTenants.filter(Boolean)
      : ['FAMILY'],
    petsAllowed: Boolean(property.petsAllowed),
    description: property.description ?? '',
    houseRules: property.houseRules ?? '',
    amenities: Array.isArray(property.amenityCodes)
      ? property.amenityCodes
      : Array.isArray(property.amenities)
        ? property.amenities.map((a: any) => (typeof a === 'string' ? a : a?.code)).filter(Boolean)
        : [],
  };

  const rawStep = Number(property.wizardStep ?? 1);
  const initialStep = Number.isFinite(rawStep) ? Math.max(0, Math.min(9, rawStep - 1)) : 0;

  return { draft, initialStep };
}

/**
 * Classifies how /dashboard/properties/new?id=<id> should handle a loaded property's status.
 */
export function evaluateDraftResumeStatus(status: string): 'RESUME' | 'REDIRECT_EDIT' | 'INELIGIBLE' {
  if (status === 'DRAFT') return 'RESUME';
  if (['LISTED_PRIVATELY', 'ACTIVE', 'PENDING_VERIFICATION', 'REJECTED', 'PAUSED'].includes(status)) {
    return 'REDIRECT_EDIT';
  }
  return 'INELIGIBLE';
}
