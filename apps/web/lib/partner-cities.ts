export interface PartnerCityOption {
  city: string;
  state: string;
  label: string;
  aliases: readonly string[];
}

export const PARTNER_CITY_OPTIONS: readonly PartnerCityOption[] = [
  {
    city: 'Bengaluru',
    state: 'Karnataka',
    label: 'Bengaluru, Karnataka',
    aliases: ['bengaluru', 'bangalore', 'bengalore', 'bangaluru', 'blr', 'bengaluru urban', 'bangalore urban'],
  },
  {
    city: 'Bhubaneswar',
    state: 'Odisha',
    label: 'Bhubaneswar, Odisha',
    aliases: ['bhubaneswar', 'bhubaneshwar', 'bhuvaneswar', 'bhuvaneshwar', 'bhubneswar', 'bhubneshwar', 'bbsr'],
  },
] as const;

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function matchPartnerCityOption(rawCity?: string | null): PartnerCityOption | undefined {
  if (!rawCity) return undefined;
  const key = normalizeKey(rawCity);
  if (!key) return undefined;
  return PARTNER_CITY_OPTIONS.find(
    (opt) => normalizeKey(opt.city) === key || opt.aliases.includes(key),
  );
}

export function normalizePartnerCity(rawCity?: string | null): string | null {
  return matchPartnerCityOption(rawCity)?.city ?? null;
}

export function isAllowedPartnerCity(rawCity?: string | null): boolean {
  return Boolean(matchPartnerCityOption(rawCity));
}
