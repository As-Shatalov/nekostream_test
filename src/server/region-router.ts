import type { DatabaseSync } from 'node:sqlite';
import { effectiveAccountRegion, isRegionCode, evaluateRegionMode, type RegionCode, type RegionMode, type ContentRegionMode } from './region-policy.ts';

type Account = Parameters<typeof effectiveAccountRegion>[0];
export type RegionContext = {
  recommendationRegion: RegionCode;
  accessRegion: RegionCode;
  accessSource: 'trusted_edge' | 'unknown';
};

/** trustedCountryRegion must originate from server-controlled infrastructure,
 * never directly from a client header, phone number or residence claim. */
export function resolveRegionContext(account: Account, trustedCountryRegion?: unknown): RegionContext {
  const trusted = isRegionCode(trustedCountryRegion) && trustedCountryRegion !== 'GLOBAL';
  return {
    recommendationRegion: effectiveAccountRegion(account),
    accessRegion: trusted ? trustedCountryRegion : 'GLOBAL',
    accessSource: trusted ? 'trusted_edge' : 'unknown'
  };
}

const serviceRank: Record<RegionMode, number> = { active: 0, read_only: 1, disabled: 2 };
const contentRank: Record<ContentRegionMode, number> = { inherit: 0, hidden: 1, blocked: 2 };

export function resolveServiceMode(db: DatabaseSync, region: RegionCode): RegionMode {
  const rows = db.prepare("SELECT service_mode FROM region_policies WHERE code IN ('GLOBAL',?)").all(region) as {service_mode: RegionMode}[];
  if (rows.length !== (region === 'GLOBAL' ? 1 : 2)) throw new Error('Missing regional service policy');
  return rows.reduce<RegionMode>((mode,row) => serviceRank[row.service_mode] > serviceRank[mode] ? row.service_mode : mode, 'active');
}

export function resolveContentMode(db: DatabaseSync, region: RegionCode, videoId: string): ContentRegionMode {
  const rows = db.prepare("SELECT mode FROM video_region_rules WHERE video_id=? AND region_code IN ('GLOBAL',?)").all(videoId,region) as {mode: ContentRegionMode}[];
  return rows.reduce<ContentRegionMode>((mode,row) => contentRank[row.mode] > contentRank[mode] ? row.mode : mode, 'inherit');
}

/** Additional restriction only; existing privacy and authentication checks
 * remain mandatory. Hidden videos are excluded from discovery, not direct access. */
export function evaluateRegionalAccess(db: DatabaseSync, context: RegionContext, method: string, videoId?: string) {
  const serviceMode = resolveServiceMode(db, context.accessRegion);
  const serviceDecision = evaluateRegionMode(serviceMode, method);
  const contentMode = videoId === undefined ? 'inherit' : resolveContentMode(db, context.accessRegion, videoId);
  return {
    serviceMode, serviceDecision, contentMode,
    discoverable: serviceDecision === 'allow' && contentMode === 'inherit',
    playable: serviceDecision === 'allow' && contentMode !== 'blocked',
    // No physical storage routing or HTTP enforcement is enabled here.
    storageRoutingActive: false as const
  };
}
