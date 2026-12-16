/**
 * Region-neutral domain types and policy helpers.
 *
 * A telephone country code suggests the NUMBERING PLAN, not citizenship,
 * residency or present location. Do not select legal storage or block access
 * based on this hint alone. There is no SMS verification in NekoStream yet.
 */
export const REGION_CODES = ['GLOBAL', 'EU', 'RU', 'OTHER'] as const;
export type RegionCode = (typeof REGION_CODES)[number];
export type HomeRegion = RegionCode | 'UNASSIGNED';
export type RegionMode = 'active' | 'read_only' | 'disabled';
export type ContentRegionMode = 'inherit' | 'hidden' | 'blocked';

export const REGIONS: ReadonlyArray<{ code: RegionCode; label: string }> = [
  { code: 'GLOBAL', label: 'Общий регион' },
  { code: 'EU', label: 'Европейский союз' },
  { code: 'RU', label: 'Россия' },
  { code: 'OTHER', label: 'Остальные страны' }
];

export function isRegionCode(value: unknown): value is RegionCode {
  return typeof value === 'string' && (REGION_CODES as readonly string[]).includes(value);
}

export type RecommendationWeights = {
  recencyFactor: number;
  recencyHours: number;
  popularityDivisor: number;
  engagementFactor: number;
  affinityBonus: number;
  followBonus: number;
};

export const DEFAULT_RECOMMENDATIONS: Readonly<RecommendationWeights> = Object.freeze({
  recencyFactor: 2.2,
  recencyHours: 96,
  popularityDivisor: 3,
  engagementFactor: 1,
  affinityBonus: 0.9,
  followBonus: 1.4
});

const BOUNDS: Record<keyof RecommendationWeights, [number, number]> = {
  recencyFactor: [0, 10],
  recencyHours: [1, 720],
  popularityDivisor: [0.1, 100],
  engagementFactor: [0, 10],
  affinityBonus: [0, 10],
  followBonus: [0, 10]
};

/** Validated per-region overrides; an empty object inherits GLOBAL. */
export function validateRecommendationOverride(value: unknown): Partial<RecommendationWeights> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Regional recommendation override must be an object');
  }
  const input = value as Record<string, unknown>;
  const result: Partial<RecommendationWeights> = {};
  for (const [key, val] of Object.entries(input)) {
    if (!(key in BOUNDS)) throw new Error(`Unknown recommendation parameter: ${key}`);
    const field = key as keyof RecommendationWeights;
    const [min, max] = BOUNDS[field];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) {
      throw new Error(`Invalid recommendation parameter: ${key} (allowed: ${min}..${max})`);
    }
    result[field] = val;
  }
  return result;
}

export function inheritedRecommendations(
  globalOverride: Partial<RecommendationWeights>,
  regionalOverride: Partial<RecommendationWeights> = {}
): RecommendationWeights {
  return { ...DEFAULT_RECOMMENDATIONS, ...globalOverride, ...regionalOverride };
}

type RecommendationVideo = {
  published_at: string;
  views: number;
  likes: number;
  favorites_count: number;
  comments_count: number;
  category: string;
  creator_id: string;
};

/** Identical to the former scoring formula with default weights. */
export function scoreRecommendation(
  video: RecommendationVideo,
  affinities: ReadonlySet<string>,
  followedCreators: ReadonlySet<string>,
  weights: RecommendationWeights = DEFAULT_RECOMMENDATIONS,
  at: number = Date.now()
): number {
  const ageHours = Math.max(1, (at - new Date(video.published_at).getTime()) / 3_600_000);
  const recency = Math.exp(-ageHours / weights.recencyHours) * weights.recencyFactor;
  const popularity = Math.log10(Number(video.views) + 10) / weights.popularityDivisor;
  const engagement = (
    Number(video.likes) + Number(video.favorites_count) * 1.4 + Number(video.comments_count) * 1.8
  ) / Math.max(100, Number(video.views)) * weights.engagementFactor;
  const affinity = affinities.has(video.category) ? weights.affinityBonus : 0;
  const following = followedCreators.has(video.creator_id) ? weights.followBonus : 0;
  return recency + popularity + engagement + affinity + following;
}

type RegionAccount = {
  home_region?: string | null;
  region_source?: string | null;
} | null | undefined;

/** Never use an unverified phone hint or legacy data to select a regional policy. */
export function effectiveAccountRegion(account: RegionAccount): RegionCode {
  if (
    account &&
    (account.region_source === 'verified_phone' || account.region_source === 'manual_review') &&
    isRegionCode(account.home_region)
  ) {
    return account.home_region;
  }
  return 'GLOBAL';
}

export type PhoneRegionHint = {
  suggestedRegion: HomeRegion;
  numberingCode: string | null;
  ambiguous: boolean;
  verified: false;
};

// Only unambiguous, explicitly listed examples are recognized by this
// preliminary helper. Full international parsing needs libphonenumber later.
const EU_CALLING_CODES = [
  '30', '31', '32', '33', '34', '36', '39', '40', '43', '45', '46', '48', '49',
  '351', '352', '353', '356', '357', '358', '359', '370', '371', '372',
  '385', '386', '420', '421'
].sort((a, b) => b.length - a.length);

const OTHER_CALLING_CODES = ['44', '81', '82', '86', '91', '61', '64', '55', '52', '54']
  .sort((a, b) => b.length - a.length);

/**
 * A number is an unverified hint only. +7 (RU/KZ) and +1 (NANP) are
 * intentionally UNASSIGNED, as they do not uniquely identify a country.
 */
export function phoneRegionHint(phoneE164: string): PhoneRegionHint {
  if (!/^\+[1-9]\d{6,14}$/.test(phoneE164)) {
    return { suggestedRegion: 'UNASSIGNED', numberingCode: null, ambiguous: true, verified: false };
  }
  const digits = phoneE164.slice(1);
  if (digits.startsWith('7') || digits.startsWith('1')) {
    return { suggestedRegion: 'UNASSIGNED', numberingCode: digits[0], ambiguous: true, verified: false };
  }
  const euCode = EU_CALLING_CODES.find(code => digits.startsWith(code));
  if (euCode) {
    return { suggestedRegion: 'EU', numberingCode: euCode, ambiguous: false, verified: false };
  }
  const otherCode = OTHER_CALLING_CODES.find(code => digits.startsWith(code));
  if (otherCode) {
    return { suggestedRegion: 'OTHER', numberingCode: otherCode, ambiguous: false, verified: false };
  }
  return { suggestedRegion: 'UNASSIGNED', numberingCode: null, ambiguous: true, verified: false };
}

// EU member state ISO 3166-1 alpha-2 codes. This maps the country of the
// PHONE NUMBER after verification; residence and lawful data location require
// separate evidence and policy checks.
const EU_COUNTRIES = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR',
  'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK',
  'SI', 'ES', 'SE'
]);

/**
 * Used only once a trusted phone parser has resolved the full calling plan
 * and the user has passed number ownership verification (SMS, etc.).
 *
 * A verified number's country is NOT proof of country of residence.
 */
export function verifiedPhoneCountryHint(countryIso2: string, ownershipVerified: boolean): HomeRegion {
  if (!ownershipVerified) return 'UNASSIGNED';
  const country = countryIso2.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(country) || ['ZZ', 'XX'].includes(country)) return 'UNASSIGNED';
  if (country === 'RU') return 'RU';
  if (EU_COUNTRIES.has(country)) return 'EU';
  return 'OTHER';
}

export function evaluateRegionMode(mode: RegionMode, method: string): 'allow' | 'read_only' | 'disabled' {
  if (mode === 'disabled') return 'disabled';
  if (mode === 'read_only' && !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())) {
    return 'read_only';
  }
  return 'allow';
}
