import type { DatabaseSync } from 'node:sqlite';
import {
  REGIONS, isRegionCode, inheritedRecommendations, validateRecommendationOverride,
  type RegionCode, type RegionMode, type ContentRegionMode,
  type RecommendationWeights
} from './region-policy.ts';

/**
 * Region policy/control plane for today's single SQLite installation.
 * No table, column or CDN target here physically moves user or media data.
 */
export function ensureRegionSchema(db: DatabaseSync): void {
  // Existing installations keep their single-database placement. "legacy" is
  // a factual migration marker, NOT a claim of legal data residency.
  function addColumn(table: 'users' | 'videos', definition: string): void {
    const name = definition.trim().split(/\s+/)[0];
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some(col => col.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
  }
  addColumn('users', "home_region TEXT NOT NULL DEFAULT 'UNASSIGNED'");
  addColumn('users', "region_source TEXT NOT NULL DEFAULT 'unverified'");
  addColumn('users', "account_storage_zone TEXT NOT NULL DEFAULT 'legacy'");
  addColumn('videos', "origin_region TEXT NOT NULL DEFAULT 'UNASSIGNED'");
  addColumn('videos', "media_storage_zone TEXT NOT NULL DEFAULT 'legacy'");

  db.exec(`
    CREATE TABLE IF NOT EXISTS region_policies (
      code TEXT PRIMARY KEY CHECK(code IN ('GLOBAL','EU','RU','OTHER')),
      label TEXT NOT NULL,
      service_mode TEXT NOT NULL DEFAULT 'active' CHECK(service_mode IN ('active','read_only','disabled')),
      recommendation_json TEXT NOT NULL DEFAULT '{}',
      account_storage_target TEXT NOT NULL DEFAULT 'not_provisioned',
      media_storage_target TEXT NOT NULL DEFAULT 'not_provisioned',
      cdn_target TEXT NOT NULL DEFAULT 'not_provisioned',
      updated_at TEXT NOT NULL,
      updated_by TEXT
    );
    CREATE TABLE IF NOT EXISTS video_region_rules (
      region_code TEXT NOT NULL REFERENCES region_policies(code),
      video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
      mode TEXT NOT NULL CHECK(mode IN ('hidden','blocked')),
      reason TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      updated_by TEXT,
      PRIMARY KEY(region_code,video_id)
    );
    CREATE INDEX IF NOT EXISTS idx_video_region_rules_video ON video_region_rules(video_id);
    CREATE INDEX IF NOT EXISTS idx_users_home_region ON users(home_region);
    CREATE INDEX IF NOT EXISTS idx_videos_origin_region ON videos(origin_region);
  `);

  const insert = db.prepare(`INSERT OR IGNORE INTO region_policies (code,label,updated_at)
    VALUES (?,?,?)`);
  for (const { code, label } of REGIONS) insert.run(code, label, new Date().toISOString());
}

type RegionPolicyRow = {
  code: RegionCode;
  label: string;
  service_mode: RegionMode;
  recommendation_json: string;
  account_storage_target: string;
  media_storage_target: string;
  cdn_target: string;
  updated_at: string;
  updated_by: string | null;
};

function rowFor(db: DatabaseSync, code: RegionCode): RegionPolicyRow {
  const row = db.prepare('SELECT * FROM region_policies WHERE code=?').get(code) as RegionPolicyRow | undefined;
  if (!row) throw new Error(`Region policy not found: ${code}`);
  return row;
}

function readOverride(raw: string): Partial<RecommendationWeights> {
  return validateRecommendationOverride(JSON.parse(raw));
}

export function listRegionPolicies(db: DatabaseSync) {
  return REGIONS.map(({ code }) => {
    const row = rowFor(db, code);
    return {
      code: row.code,
      label: row.label,
      serviceMode: row.service_mode,
      recommendationOverride: readOverride(row.recommendation_json),
      // A declared target is not a provisioned server. Targets cannot be
      // changed using this API until actual residency migration is built.
      accountStorageTarget: row.account_storage_target,
      mediaStorageTarget: row.media_storage_target,
      cdnTarget: row.cdn_target,
      operational: false,
      updatedAt: row.updated_at
    };
  });
}

export function recommendationSettingsForRegion(db: DatabaseSync, code: RegionCode): RecommendationWeights {
  const global = readOverride(rowFor(db, 'GLOBAL').recommendation_json);
  const local = code === 'GLOBAL' ? {} : readOverride(rowFor(db, code).recommendation_json);
  return inheritedRecommendations(global, local);
}

export function updateRegionPolicy(
  db: DatabaseSync,
  code: RegionCode,
  changes: {
    serviceMode?: RegionMode;
    recommendationOverride?: Partial<RecommendationWeights>;
  },
  actorId: string
) {
  const current = rowFor(db, code);
  const mode = changes.serviceMode ?? current.service_mode;
  if (!['active', 'read_only', 'disabled'].includes(mode)) throw new Error('Invalid regional service mode');
  const override = changes.recommendationOverride === undefined
    ? readOverride(current.recommendation_json)
    : validateRecommendationOverride(changes.recommendationOverride);
  db.prepare(`UPDATE region_policies SET service_mode=?,recommendation_json=?,updated_at=?,updated_by=? WHERE code=?`)
    .run(mode, JSON.stringify(override), new Date().toISOString(), actorId, code);
  return listRegionPolicies(db).find(region => region.code === code)!;
}

export function listVideoRegionRules(db: DatabaseSync, videoId: string) {
  return REGIONS.map(({ code, label }) => {
    const rule = db.prepare('SELECT mode,reason,updated_at FROM video_region_rules WHERE region_code=? AND video_id=?')
      .get(code, videoId) as { mode: ContentRegionMode; reason: string; updated_at: string } | undefined;
    return { code, label, mode: rule?.mode ?? 'inherit', reason: rule?.reason ?? '', updatedAt: rule?.updated_at ?? null };
  });
}

export function updateVideoRegionRule(
  db: DatabaseSync,
  videoId: string,
  code: RegionCode,
  mode: ContentRegionMode,
  reason: string,
  actorId: string
): void {
  if (!isRegionCode(code)) throw new Error('Unknown region');
  if (!['inherit', 'hidden', 'blocked'].includes(mode)) throw new Error('Invalid video region mode');
  const exists = db.prepare('SELECT id FROM videos WHERE id=?').get(videoId);
  if (!exists) throw new Error('Video not found');
  if (mode === 'inherit') {
    db.prepare('DELETE FROM video_region_rules WHERE video_id=? AND region_code=?').run(videoId, code);
    return;
  }
  db.prepare(`INSERT INTO video_region_rules (region_code,video_id,mode,reason,updated_at,updated_by)
    VALUES (?,?,?,?,?,?)
    ON CONFLICT(region_code,video_id)
    DO UPDATE SET mode=excluded.mode,reason=excluded.reason,updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
    .run(code, videoId, mode, reason.slice(0, 500), new Date().toISOString(), actorId);
}
