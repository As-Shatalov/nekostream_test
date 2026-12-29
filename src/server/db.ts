import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { ensureNodeRegistrySchema } from './region-node-registry.ts';
import { ensureRegionSchema } from './region-store.ts';
import { ensurePhoneRegionSchema } from './phone-identity.ts';

const dbFile = resolve(process.env.DATABASE_FILE || './data/nekostream.db');
mkdirSync(dirname(dbFile), { recursive: true });

export const db = new DatabaseSync(dbFile);
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

const schema = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  avatar_url TEXT NOT NULL DEFAULT '',
  banner_url TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  comment_name_mode TEXT NOT NULL DEFAULT 'display_name' CHECK(comment_name_mode IN ('display_name','username')),
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','moderator','admin')),
  suspended_until TEXT,
  banned_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS videos (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  video_url TEXT NOT NULL,
  thumbnail_url TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'IRL',
  visibility TEXT NOT NULL DEFAULT 'public' CHECK(visibility IN ('public','unlisted','private','restricted')),
  status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('draft','processing','published','blocked')),
  duration_seconds INTEGER NOT NULL DEFAULT 0,
  views INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  dislikes INTEGER NOT NULL DEFAULT 0,
  favorites_count INTEGER NOT NULL DEFAULT 0,
  comments_count INTEGER NOT NULL DEFAULT 0,
  published_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  original_video_url TEXT NOT NULL DEFAULT '',
  hls_master_url TEXT NOT NULL DEFAULT '',
  processing_progress INTEGER NOT NULL DEFAULT 100,
  processing_stage TEXT NOT NULL DEFAULT 'ready',
  processing_error TEXT,
  source_width INTEGER,
  source_height INTEGER,
  updated_at TEXT,
  moderation_state TEXT NOT NULL DEFAULT 'active' CHECK(moderation_state IN ('active','restricted','removed')),
  moderation_reason TEXT NOT NULL DEFAULT '',
  moderated_by TEXT,
  moderated_at TEXT,
  pre_moderation_status TEXT NOT NULL DEFAULT '',
  pre_moderation_visibility TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_videos_pub ON videos(status, visibility, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_videos_creator ON videos(creator_id, published_at DESC);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  system INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS video_tags (
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'user' CHECK(source IN ('user','system')),
  created_at TEXT NOT NULL,
  PRIMARY KEY(video_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_video_tags_tag ON video_tags(tag_id, video_id);

CREATE TABLE IF NOT EXISTS video_variants (
  id TEXT PRIMARY KEY,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  height INTEGER NOT NULL,
  width INTEGER NOT NULL,
  bitrate INTEGER NOT NULL DEFAULT 0,
  url TEXT NOT NULL,
  codec TEXT NOT NULL DEFAULT 'h264',
  created_at TEXT NOT NULL,
  UNIQUE(video_id, height)
);

CREATE TABLE IF NOT EXISTS processing_jobs (
  id TEXT PRIMARY KEY,
  video_id TEXT NOT NULL UNIQUE REFERENCES videos(id) ON DELETE CASCADE,
  creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'transcode',
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processing','completed','failed','cancelled')),
  stage TEXT NOT NULL DEFAULT 'queued',
  progress INTEGER NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  worker_id TEXT,
  encoder_name TEXT NOT NULL DEFAULT '',
  encoder_kind TEXT NOT NULL DEFAULT '',
  fallback_used INTEGER NOT NULL DEFAULT 0,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  technical_error TEXT NOT NULL DEFAULT '',
  queued_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_processing_jobs_queue ON processing_jobs(status, priority DESC, queued_at ASC);
CREATE INDEX IF NOT EXISTS idx_processing_jobs_creator ON processing_jobs(creator_id, status, queued_at ASC);

CREATE TABLE IF NOT EXISTS processing_job_events (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES processing_jobs(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT '',
  progress INTEGER NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_processing_job_events_job ON processing_job_events(job_id, created_at DESC);

CREATE TABLE IF NOT EXISTS video_thumbnail_candidates (
  id TEXT PRIMARY KEY,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  time_seconds REAL NOT NULL DEFAULT 0,
  url TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'auto' CHECK(kind IN ('auto','manual')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_thumbnail_candidates_video ON video_thumbnail_candidates(video_id, time_seconds ASC);

CREATE TABLE IF NOT EXISTS upload_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  temp_name TEXT NOT NULL,
  thumbnail_temp_name TEXT NOT NULL DEFAULT '',
  received_bytes INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK(visibility IN ('public','unlisted','private')),
  tags TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'uploading' CHECK(status IN ('uploading','assembling','completed','cancelled','failed')),
  video_id TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_upload_sessions_user ON upload_sessions(user_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS video_views (
  id TEXT PRIMARY KEY,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  session_id TEXT NOT NULL,
  viewer_key TEXT NOT NULL DEFAULT '',
  watch_seconds INTEGER NOT NULL DEFAULT 0,
  current_position REAL NOT NULL DEFAULT 0,
  completion REAL NOT NULL DEFAULT 0,
  counted INTEGER NOT NULL DEFAULT 0,
  counted_at TEXT,
  last_seen_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_views_video_time ON video_views(video_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_views_video_viewer ON video_views(video_id, viewer_key, counted_at DESC);

CREATE TABLE IF NOT EXISTS video_reactions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  reaction TEXT NOT NULL CHECK(reaction IN ('like','dislike')),
  created_at TEXT NOT NULL,
  PRIMARY KEY(user_id, video_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  likes INTEGER NOT NULL DEFAULT 0,
  dislikes INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_video ON comments(video_id, created_at DESC);

CREATE TABLE IF NOT EXISTS comment_likes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY(user_id, comment_id)
);

CREATE TABLE IF NOT EXISTS comment_dislikes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY(user_id, comment_id)
);

CREATE TABLE IF NOT EXISTS favorites (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY(user_id, video_id)
);

CREATE TABLE IF NOT EXISTS watch_later (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY(user_id, video_id)
);

CREATE TABLE IF NOT EXISTS history (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  progress_seconds INTEGER NOT NULL DEFAULT 0,
  last_watched_at TEXT NOT NULL,
  PRIMARY KEY(user_id, video_id)
);

CREATE TABLE IF NOT EXISTS follows (
  follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY(follower_id, creator_id)
);

CREATE TABLE IF NOT EXISTS playlists (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('public','unlisted','private')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_playlists_owner ON playlists(owner_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS playlist_items (
  playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  added_at TEXT NOT NULL,
  PRIMARY KEY(playlist_id, video_id)
);

CREATE TABLE IF NOT EXISTS streams (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'IRL',
  thumbnail_url TEXT NOT NULL DEFAULT '',
  hls_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'upcoming' CHECK(status IN ('live','upcoming','offline')),
  viewer_count INTEGER NOT NULL DEFAULT 0,
  scheduled_for TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stream_chat_messages (
  id TEXT PRIMARY KEY,
  stream_id TEXT NOT NULL REFERENCES streams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  read_at TEXT,
  created_at TEXT NOT NULL,
  actor_id TEXT,
  target_type TEXT,
  target_id TEXT,
  context_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at, created_at DESC);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_at TEXT,
  PRIMARY KEY(conversation_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bug_reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  steps TEXT NOT NULL DEFAULT '',
  expected TEXT NOT NULL DEFAULT '',
  actual TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT 'normal' CHECK(severity IN ('low','normal','high','critical')),
  page_url TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  client_context TEXT NOT NULL DEFAULT '{}',
  screenshot_url TEXT NOT NULL DEFAULT '',
  console_log TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT '',
  fixed_in_version TEXT NOT NULL DEFAULT '',
  linked_commit TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','triaged','in_progress','resolved','closed')),
  admin_notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bug_reports_status ON bug_reports(status,severity,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bug_reports_reporter ON bug_reports(reporter_id,created_at DESC);


CREATE TABLE IF NOT EXISTS bug_report_events (
  id TEXT PRIMARY KEY,
  bug_report_id TEXT NOT NULL REFERENCES bug_reports(id) ON DELETE CASCADE,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  from_status TEXT NOT NULL DEFAULT '',
  to_status TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bug_report_events_bug ON bug_report_events(bug_report_id,created_at ASC);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK(target_type IN ('video','comment','user')),
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved','dismissed')),
  moderator_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS squads (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  banner_url TEXT NOT NULL DEFAULT '',
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS squad_members (
  squad_id TEXT NOT NULL REFERENCES squads(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('owner','manager','member')),
  created_at TEXT NOT NULL,
  PRIMARY KEY(squad_id, user_id)
);

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
`;

db.exec(schema);

function columnExists(table: string, column: string) {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some(row => row.name === column);
}

function addColumn(table: string, definition: string) {
  const column = definition.trim().split(/\s+/)[0];
  if (!columnExists(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
}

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
ensureNodeRegistrySchema(db);
ensurePhoneRegionSchema(db);

// Rows created by v1-v5 may already have incremented videos.views using the old 5 second rule.
// Mark them as credited so an old session cannot be credited a second time after upgrading.
db.exec(`
  UPDATE video_views
  SET
    counted = CASE WHEN watch_seconds >= 5 THEN 1 ELSE counted END,
    counted_at = CASE
      WHEN watch_seconds >= 5 AND counted_at IS NULL THEN created_at
      ELSE counted_at
    END,
    last_seen_at = CASE
      WHEN last_seen_at = '' THEN created_at
      ELSE last_seen_at
    END
`);

export function now() {
  return new Date().toISOString();
}

export function uid() {
  return crypto.randomUUID();
}

export function slugify(value: string) {
  return value
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || `tag-${uid().slice(0, 8)}`;
}

export function publicUser(row: any) {
  if (!row) return null;
  const { password_hash, ...safe } = row;
  return safe;
}

export function ensureTag(name: string, system = false) {
  const clean = name.normalize('NFKC').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!clean) return null;
  const existing = db.prepare('SELECT * FROM tags WHERE name = ? COLLATE NOCASE').get(clean) as any;
  if (existing) return existing;
  const row = { id: uid(), name: clean, slug: slugify(clean), system: system ? 1 : 0, created_at: now() };
  let slug = row.slug;
  let suffix = 1;
  while (db.prepare('SELECT 1 FROM tags WHERE slug=?').get(slug)) slug = `${row.slug}-${suffix++}`;
  db.prepare('INSERT INTO tags (id,slug,name,system,created_at) VALUES (?,?,?,?,?)').run(row.id, slug, row.name, row.system, row.created_at);
  return { ...row, slug };
}

export function setVideoTags(videoId: string, names: string[], source: 'user' | 'system' = 'user') {
  const unique = [...new Set(names.map(x => x.normalize('NFKC').trim()).filter(Boolean))].slice(0, 12);
  db.prepare('DELETE FROM video_tags WHERE video_id=?').run(videoId);
  const insert = db.prepare('INSERT OR IGNORE INTO video_tags (video_id,tag_id,source,created_at) VALUES (?,?,?,?)');
  for (const name of unique) {
    const tag = ensureTag(name, source === 'system');
    if (tag) insert.run(videoId, tag.id, source, now());
  }
}

export function getVideoTags(videoId: string) {
  return db.prepare(`
    SELECT t.id,t.name,t.slug,vt.source
    FROM video_tags vt JOIN tags t ON t.id=vt.tag_id
    WHERE vt.video_id=? ORDER BY t.name COLLATE NOCASE
  `).all(videoId);
}

export const notify = (userId: string, type: string, message: string, options: { actorId?: string | null; targetType?: string | null; targetId?: string | null; context?: Record<string, unknown> } = {}) => {
  db.prepare(`
    INSERT INTO notifications (id,user_id,type,message,read_at,created_at,actor_id,target_type,target_id,context_json)
    VALUES (?,?,?,?,NULL,?,?,?,?,?)
  `).run(
    uid(), userId, type, message.slice(0, 500), now(),
    options.actorId ?? null, options.targetType ?? null, options.targetId ?? null,
    JSON.stringify(options.context || {})
  );
};

function seedTaxonomy() {
  const categories = [
    ['anime', 'Anime', 'Аниме, анимация и культура фандомов'],
    ['games', 'Games', 'Игры, стримы, обзоры и разработка'],
    ['music', 'Music', 'Музыка, каверы и концерты'],
    ['tech', 'Tech', 'Технологии, железо, ИИ и разработка'],
    ['art', 'Art', 'Рисование, дизайн и творчество'],
    ['education', 'Education', 'Обучение, наука и разборы'],
    ['irl', 'IRL', 'Vlog, жизнь, путешествия и прочее']
  ];
  const insert = db.prepare('INSERT OR IGNORE INTO categories (id,slug,name,description,active,sort_order,created_at) VALUES (?,?,?,?,1,?,?)');
  categories.forEach(([slug, name, description], index) => insert.run(uid(), slug, name, description, index, now()));
  ensureTag(process.env.DEFAULT_VIDEO_TAG || 'NekoStream', true);
}

export function seedIfEmpty() {
  seedTaxonomy();
  const count = db.prepare('SELECT COUNT(*) AS c FROM videos').get() as { c: number };
  if (count.c > 0) {
    const untagged = db.prepare(`SELECT id,category FROM videos v WHERE NOT EXISTS (SELECT 1 FROM video_tags vt WHERE vt.video_id=v.id)`).all() as Array<{ id: string; category: string }>;
    for (const video of untagged) setVideoTags(video.id, [process.env.DEFAULT_VIDEO_TAG || 'NekoStream', video.category], 'system');
    return;
  }

  const insertUser = db.prepare(`
    INSERT INTO users (id,email,username,display_name,password_hash,avatar_url,banner_url,bio,role,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `);
  const creators = [
    ['mika@example.invalid','mika','Mika','https://i.pravatar.cc/160?img=47','https://picsum.photos/seed/mikabanner/1200/300','Аниме, арт и уютные стримы.'],
    ['pixel@example.invalid','pixelfox','PixelFox','https://i.pravatar.cc/160?img=12','https://picsum.photos/seed/pixelbanner/1200/300','Игры, технологии и немного хаоса.'],
    ['luna@example.invalid','lunasound','Luna Sound','https://i.pravatar.cc/160?img=32','https://picsum.photos/seed/lunabanner/1200/300','Музыка, каверы и лайвы.'],
    ['neko@example.invalid','nekolab','NekoLab','https://i.pravatar.cc/160?img=5','https://picsum.photos/seed/nekobanner/1200/300','Эксперименты, ИИ и железо.']
  ];
  const ids: string[] = [];
  for (const c of creators) {
    const id = uid(); ids.push(id);
    insertUser.run(id,c[0],c[1],c[2],bcrypt.hashSync(uid(),10),c[3],c[4],c[5],'user',now());
  }

  const samples = [
    ['Ночь в неоновом Токио — speedpaint','Art','https://storage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4'],
    ['Я собрал мини-ПК для локального ИИ','Tech','https://storage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4'],
    ['Лучшие инди-игры недели','Games','https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4'],
    ['Lo-fi live session: rain room','Music','https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerEscapes.mp4'],
    ['Как работает recommendation feed','Education','https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerFun.mp4'],
    ['VRM персонаж за один вечер','Tech','https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerJoyrides.mp4'],
    ['Аниме-фоны: свет и глубина','Anime','https://storage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4'],
    ['24 часа делаю игру про кота','Games','https://storage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4'],
    ['Город после дождя — cinematic walk','IRL','https://storage.googleapis.com/gtv-videos-bucket/sample/WeAreGoingOnBullrun.mp4'],
    ['Синтезатор из ничего: саунд-дизайн','Music','https://storage.googleapis.com/gtv-videos-bucket/sample/VolkswagenGTIReview.mp4'],
    ['Почему локальные модели снова интересны','Tech','https://storage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4'],
    ['Рисую персонажа по 3 цветам','Art','https://storage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4']
  ];
  const insertVideo = db.prepare(`
    INSERT INTO videos (id,creator_id,title,description,video_url,thumbnail_url,category,visibility,status,duration_seconds,views,likes,dislikes,favorites_count,comments_count,published_at,created_at,original_video_url,hls_master_url,processing_progress,processing_stage,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  samples.forEach((v,i)=>{
    const id = uid();
    const t = new Date(Date.now()-i*8.5*3600000).toISOString();
    insertVideo.run(id,ids[i%ids.length],v[0],'Демо-видео NekoStream. Здесь будет описание автора, ссылки и главы.',v[2],`https://picsum.photos/seed/neko${i+1}/1280/720`,v[1],'public','published',300+i*41,1200+i*873,80+i*17,i%4,20+i*5,4+i,t,t,v[2],'',100,'ready',t);
    setVideoTags(id, [process.env.DEFAULT_VIDEO_TAG || 'NekoStream', v[1]], 'system');
  });

  const insertStream = db.prepare(`INSERT INTO streams (id,creator_id,title,category,thumbnail_url,hls_url,status,viewer_count,scheduled_for,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`);
  insertStream.run(uid(),ids[0],'Рисуем новый аватар вместе','Art','https://picsum.photos/seed/live1/1280/720','https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8','live',482,null,now());
  insertStream.run(uid(),ids[1],'Ночной ranked + болтовня','Games','https://picsum.photos/seed/live2/1280/720','https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8','live',251,null,now());
  insertStream.run(uid(),ids[2],'Акустический сет','Music','https://picsum.photos/seed/live3/1280/720','','upcoming',0,new Date(Date.now()+86400000).toISOString(),now());
}

seedIfEmpty();
