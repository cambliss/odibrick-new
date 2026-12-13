export interface PartnerCityDefinition {
  city: string;
  state: string;
  aliases: readonly string[];
}

export const PARTNER_CITY_CATALOG: readonly PartnerCityDefinition[] = [
  {
    city: 'Bengaluru',
    state: 'Karnataka',
    aliases: [
      'bengaluru',
      'bangalore',
      'bengalore',
      'bangaluru',
      'blr',
      'bengaluru urban',
      'bangalore urban',
    ],
  },
  {
    city: 'Bhubaneswar',
    state: 'Odisha',
    aliases: [
      'bhubaneswar',
      'bhubaneshwar',
      'bhuvaneswar',
      'bhuvaneshwar',
      'bhubneswar',
      'bhubneshwar',
      'bbsr',
    ],
  },
] as const;

export const DEFAULT_PARTNER_ALLOWED_CITIES: readonly string[] = ['Bengaluru', 'Bhubaneswar'] as const;

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function findCatalogEntry(raw: string): PartnerCityDefinition | undefined {
  const key = normalizeKey(raw);
  if (!key) return undefined;
  return PARTNER_CITY_CATALOG.find(
    (entry) => normalizeKey(entry.city) === key || entry.aliases.includes(key),
  );
}

/**
  * Resolves the configured partner city allowlist from PARTNER_ALLOWED_CITIES.
  * Defaults to ['Bengaluru', 'Bhubaneswar'] when unset.
  * Fails closed if PARTNER_ALLOWED_CITIES is set to an empty or unparseable list.
  */
export function resolvePartnerAllowedCities(rawList?: string): string[] {
  const raw = rawList !== undefined ? rawList : process.env.PARTNER_ALLOWED_CITIES;
  if (raw === undefined || raw.trim() === '') {
    return [...DEFAULT_PARTNER_ALLOWED_CITIES];
  }

  const parsed = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => findCatalogEntry(item)?.city ?? item);

  const unique = Array.from(new Set(parsed));
  if (!unique.length) {
    throw new Error('FATAL: PARTNER_ALLOWED_CITIES must contain at least one valid city.');
  }
  return unique;
}

export type PartnerCityValidationResult =
  | { ok: true; city: string; defaultState?: string }
  | { ok: false; message: string };

/**
  * Normalizes and validates a property city against the configured partner allowlist.
  * Maps known aliases (e.g. Bangalore -> Bengaluru, Bhubaneshwar -> Bhubaneswar) to canonical values.
  */
export function validatePartnerCity(
  rawCity: string | null | undefined,
  allowedCities: readonly string[] = DEFAULT_PARTNER_ALLOWED_CITIES,
): PartnerCityValidationResult {
  const trimmed = (rawCity ?? '').trim();
  if (!trimmed) {
    return {
      ok: false,
      message: `City is required. Supported cities are: ${allowedCities.join(', ')}.`,
    };
  }

  const catalogMatch = findCatalogEntry(trimmed);
  const candidate = catalogMatch?.city ?? trimmed;
  const matchedAllowed = allowedCities.find((c) => normalizeKey(c) === normalizeKey(candidate));

  if (!matchedAllowed) {
    return {
      ok: false,
      message: `City "${trimmed}" is not supported in partner onboarding mode. Supported cities: ${allowedCities.join(', ')}.`,
    };
  }

  return {
    ok: true,
    city: matchedAllowed,
    defaultState: catalogMatch?.state,
  };
}
