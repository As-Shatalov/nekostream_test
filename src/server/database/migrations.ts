import {ensureExperimentSchema} from '../modules/videos/experiment-store.ts';
import type { DatabaseSync } from 'node:sqlite';
import { ensureNodeRegistrySchema } from '../region-node-registry.ts';
import { ensureRegionSchema } from '../region-store.ts';
import { ensurePhoneRegionSchema } from '../phone-identity.ts';
import { schema } from './schema.ts';

/** Keep the existing additive migration sequence and make the schema upgrade atomic.
 * Caller must not already have an open transaction. No database is opened here. */
export function initializeSchema(db:DatabaseSync) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(schema);
    function columnExists(table: string, column: string) {
      const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      return rows.some(row => row.name === column);
    }

    function addColumn(table: string, definition: string) {
      const column = definition.trim().split(/\s+/)[0];
      if (!columnExists(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
    }

    // Only databases lacking the credit flag need the old five-second backfill.
    const needsLegacyViewCredit = !columnExists('video_views','counted');

    // Additive migrations keep databases created by v1/v2 working.
    addColumn('videos', "original_video_url TEXT NOT NULL DEFAULT ''");
    addColumn('videos', "hls_master_url TEXT NOT NULL DEFAULT ''");
    addColumn('videos', "processing_progress INTEGER NOT NULL DEFAULT 100");
    addColumn('videos', "processing_stage TEXT NOT NULL DEFAULT 'ready'");
    addColumn('videos', "processing_error TEXT");
    addColumn('videos', "source_width INTEGER");
    addColumn('videos', "source_height INTEGER");
    addColumn('videos', "updated_at TEXT");
    addColumn('videos', "moderation_state TEXT NOT NULL DEFAULT 'active'");
    addColumn('videos', "moderation_reason TEXT NOT NULL DEFAULT ''");
    addColumn('videos', "moderated_by TEXT");
    addColumn('videos', "moderated_at TEXT");
    addColumn('videos', "pre_moderation_status TEXT NOT NULL DEFAULT ''");
    addColumn('videos', "pre_moderation_visibility TEXT NOT NULL DEFAULT ''");
    addColumn('videos', "thumbnail_source TEXT NOT NULL DEFAULT 'auto'");
    addColumn('videos', 'thumbnail_time_seconds REAL');
    addColumn('processing_jobs', "encoder_name TEXT NOT NULL DEFAULT ''");
    addColumn('processing_jobs', "encoder_kind TEXT NOT NULL DEFAULT ''");
    addColumn('processing_jobs', "fallback_used INTEGER NOT NULL DEFAULT 0");
    addColumn('processing_jobs', "cancel_requested INTEGER NOT NULL DEFAULT 0");
    addColumn('processing_jobs', "technical_error TEXT NOT NULL DEFAULT ''");
    addColumn('notifications', 'actor_id TEXT');
    addColumn('notifications', 'target_type TEXT');
    addColumn('notifications', 'target_id TEXT');
    addColumn('notifications', "context_json TEXT NOT NULL DEFAULT '{}'");
    addColumn('bug_reports', "client_context TEXT NOT NULL DEFAULT '{}'");
    addColumn('bug_reports', "screenshot_url TEXT NOT NULL DEFAULT ''");
    addColumn('bug_reports', "console_log TEXT NOT NULL DEFAULT ''");
    addColumn('bug_reports', "app_version TEXT NOT NULL DEFAULT ''");
    addColumn('bug_reports', "fixed_in_version TEXT NOT NULL DEFAULT ''");
    addColumn('bug_reports', "linked_commit TEXT NOT NULL DEFAULT ''");
    addColumn('users', "comment_name_mode TEXT NOT NULL DEFAULT 'display_name'");
    addColumn('comments', "dislikes INTEGER NOT NULL DEFAULT 0");

    addColumn('video_views', "viewer_key TEXT NOT NULL DEFAULT ''");
    addColumn('video_views', "current_position REAL NOT NULL DEFAULT 0");
    addColumn('video_views', "counted INTEGER NOT NULL DEFAULT 0");
    addColumn('video_views', 'counted_at TEXT');
    addColumn('video_views', "last_seen_at TEXT NOT NULL DEFAULT ''");

    // Idempotent regionalization scaffold; legacy rows remain on their real current storage.
    ensureRegionSchema(db);
    ensureExperimentSchema(db);
    ensureNodeRegistrySchema(db);
    ensurePhoneRegionSchema(db);
    // Older databases may not have viewer_key/counted_at until the additions above.
    db.exec('CREATE INDEX IF NOT EXISTS idx_views_video_viewer ON video_views(video_id, viewer_key, counted_at DESC)');
    // Non-unique for compatibility with historical duplicate session rows.
    db.exec('CREATE INDEX IF NOT EXISTS idx_views_session_identity ON video_views(video_id, session_id, viewer_key, created_at, id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_views_credited_time ON video_views(video_id, counted_at DESC) WHERE counted=1');
    // Bound/report time-window scans and stable keyset pagination.
    db.exec('CREATE INDEX IF NOT EXISTS idx_views_retention_page ON video_views(video_id,created_at DESC,id DESC)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_views_report_start ON video_views(created_at,video_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_views_report_credit ON video_views(counted_at,video_id) WHERE counted=1');
    db.exec('CREATE INDEX IF NOT EXISTS idx_videos_report_owner ON videos(creator_id,id)');
    // Optional impression ledger: bounded persisted rows, no in-memory viewer map.
    db.exec(`
      CREATE TABLE IF NOT EXISTS analytics_impressions(
        id TEXT PRIMARY KEY, video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
        viewer_key TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('recommended','search','top','related')),
        created_at TEXT NOT NULL, clicked_at TEXT, credited_view_id TEXT UNIQUE REFERENCES video_views(id) ON DELETE SET NULL, credited_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_traffic_time ON analytics_impressions(created_at,id);
      CREATE INDEX IF NOT EXISTS idx_traffic_video_time ON analytics_impressions(video_id,created_at);
      CREATE TABLE IF NOT EXISTS analytics_traffic_budget(id INTEGER PRIMARY KEY CHECK(id=1),row_count INTEGER NOT NULL CHECK(row_count>=0));
      INSERT OR IGNORE INTO analytics_traffic_budget SELECT 1,COUNT(*) FROM analytics_impressions;
      CREATE TRIGGER IF NOT EXISTS analytics_traffic_added AFTER INSERT ON analytics_impressions BEGIN
        UPDATE analytics_traffic_budget SET row_count=row_count+1 WHERE id=1;
      END;
      CREATE TRIGGER IF NOT EXISTS analytics_traffic_removed AFTER DELETE ON analytics_impressions BEGIN
        UPDATE analytics_traffic_budget SET row_count=row_count-1 WHERE id=1;
      END;
    `);
    db.exec(`CREATE TABLE IF NOT EXISTS recommendation_analytics_settings(
      region TEXT PRIMARY KEY REFERENCES region_policies(code),
      mode TEXT NOT NULL CHECK(mode IN ('legacy','shadow','experimental')),
      weight REAL NOT NULL CHECK(weight>=0 AND weight<=1),
      experiment_percent INTEGER NOT NULL CHECK(experiment_percent>=0 AND experiment_percent<=10)
    )`);
    addColumn('recommendation_analytics_settings', 'auto_refresh INTEGER NOT NULL DEFAULT 0 CHECK(auto_refresh IN (0,1))');
    addColumn('analytics_impressions', 'experiment_key TEXT');
    addColumn('analytics_impressions', "experiment_arm TEXT CHECK(experiment_arm IN ('control','treatment'))");
    addColumn('analytics_impressions', 'exposure_id TEXT');
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_traffic_exposure_id ON analytics_impressions(exposure_id) WHERE exposure_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_traffic_experiment_time ON analytics_impressions(created_at,experiment_key) WHERE experiment_key IS NOT NULL;`);
    addColumn('recommendation_analytics_settings', 'enhanced_signals INTEGER NOT NULL DEFAULT 0 CHECK(enhanced_signals IN (0,1))');
    // Rows created by v1-v5 may already have incremented videos.views using the old 5 second rule.
    // Mark them as credited so an old session cannot be credited a second time after upgrading.
    if (needsLegacyViewCredit) db.exec(`
      UPDATE video_views
      SET counted=1, counted_at=COALESCE(counted_at,created_at)
      WHERE watch_seconds >= 5
    `);
    db.exec(`UPDATE video_views SET last_seen_at=created_at WHERE last_seen_at=''`);
    db.exec('COMMIT');
  } catch(error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
