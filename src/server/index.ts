import express, { type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { getLocalStorage, storageKeyFromUrl, type PublicStorageArea } from './storage.ts';
import { extname, resolve } from 'node:path';
import { isIP } from 'node:net';
import { db, getVideoTags, notify, now, publicUser, setVideoTags, slugify, uid } from './db.ts';
import { optionalUser, requireAuth, requireRole, setAuthCookie, signUser } from './auth.ts';
import { createVideoThumbnailCandidate, getTranscoderRuntimeInfo, requestTranscodeCancel, startTranscodeWorkers } from './transcoder.ts';
import { looksLikeImage, looksLikeImageBuffer, looksLikeVideo } from './file-signatures.ts';
import { withUploadSessionLock } from './upload-session-lock.ts';
import { ChunkUploadError, storeUploadChunk } from './upload-chunks.ts';
import { validNodeId } from './region-node-registry.ts';
import { readDiscoveryConfig, discoveryVideoPredicate } from './region-router.ts';
import { readPlaybackConfig, createVideoMediaGuard } from './video-playback-access.ts';
import { readServiceConfig, regionalServiceStatus, createRegionalServiceGuard, REGIONAL_SERVICE_MOUNTS } from './region-service.ts';
import { createPhoneRegionService } from './phone-identity.ts';
import { createTwilioPhoneProvider } from './phone-provider.ts';

import { routeParam, fail, cleanText } from './http/helpers.ts';
import { videoSelect } from './http/video-query.ts';
import { VIEW_COUNT_AFTER_SECONDS, VIEW_DEDUPE_MINUTES, thresholdForVideo } from './modules/views/metrics.ts';
import { registerAuthRoutes } from './modules/auth/routes.ts';
import { registerIdentityRoutes } from './modules/identity/routes.ts';
import { registerVideosRoutes } from './modules/videos/routes.ts';
import { registerViewsRoutes } from './modules/views/routes.ts';
import { registerSocialRoutes } from './modules/social/routes.ts';
import { registerCommentsRoutes } from './modules/comments/routes.ts';
import { registerPlaylistsRoutes } from './modules/playlists/routes.ts';
import { registerStreamsRoutes } from './modules/streams/routes.ts';
import { registerRegionalAdminRoutes } from './modules/regional-admin/routes.ts';
import { registerSquadsRoutes } from './modules/squads/routes.ts';

const discoveryConfig = readDiscoveryConfig({REGION_DISCOVERY_FILTER: process.env.REGION_DISCOVERY_FILTER, REGION_INSTANCE_CODE: process.env.REGION_INSTANCE_CODE});
const discoveryPredicate = discoveryVideoPredicate(discoveryConfig);
const localNodeId = process.env.REGION_NODE_ID || '';
if (localNodeId && !validNodeId(localNodeId)) throw new Error('Invalid REGION_NODE_ID');
const playbackConfig = readPlaybackConfig(discoveryConfig, process.env.REGION_PLAYBACK_ENFORCEMENT);
const serviceConfig = readServiceConfig(discoveryConfig.region, process.env.REGION_SERVICE_ENFORCEMENT);
const app = express();
const port = Number(process.env.PORT || 4000);
const storage = getLocalStorage();
const uploadsDir = storage.directory('uploads');
const mediaDir = storage.directory('transcoded');
const bugMediaDir = storage.directory('bug-reports');
const profileMediaDir = storage.directory('profile-media');

// Keep filesystem validation separate from the existing authorization guards.
// Do not authorize a URL alias and then let Express decode a different path.
function storagePathGuard(area: PublicStorageArea) {
  return (req:Request,res:Response,next:NextFunction) => {
    try {
      if(!req.path.startsWith('/')) return res.status(404).end();
      storage.localPath(area,...req.path.slice(1).split('/'));
      next();
    } catch { return res.status(404).end(); }
  };
}

const APP_VERSION = (() => {
  try {
    return String(JSON.parse(readFileSync(resolve('./package.json'), 'utf8')).version || 'dev');
  } catch {
    return 'dev';
  }
})();


const MAX_VIDEO_UPLOAD_BYTES = Math.max(64 * 1024 * 1024, Number(process.env.MAX_VIDEO_UPLOAD_BYTES || 1024 * 1024 * 1024) || 1024 * 1024 * 1024);
const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const UPLOAD_SESSION_TTL_MS = 24 * 60 * 60 * 1000;


const allowedOrigins = new Set(
  (
    process.env.APP_ORIGINS ||
    process.env.ALLOWED_ORIGINS ||
    'http://127.0.0.1:5173,http://localhost:5173'
  )
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
);

const allowLanOriginsInDev =
  process.env.DEV_ALLOW_LAN_ORIGINS !== 'false' &&
  process.env.NODE_ENV !== 'production';

function isPrivateIPv4(hostname: string) {
  if (isIP(hostname) !== 4) return false;

  const parts = hostname.split('.').map(Number);
  const [a, b] = parts;

  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;

  return false;
}

function isDevelopmentOriginAllowed(origin: string) {
  if (!allowLanOriginsInDev) return false;

  try {
    const url = new URL(origin);

    // Development UI is intentionally HTTP. Production origins must still be
    // explicitly listed in APP_ORIGINS.
    if (url.protocol !== 'http:') return false;

    if (['localhost', '127.0.0.1', '::1'].includes(url.hostname)) return true;
    return isPrivateIPv4(url.hostname);
  } catch {
    return false;
  }
}

app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      mediaSrc: ["'self'", 'blob:', 'https:'],
      connectSrc: ["'self'", 'https:', 'ws:', 'wss:'],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"]
    }
  }
}));
app.use(cookieParser());
// Gate API and protected media before body parsing or upload middleware.
app.use([...REGIONAL_SERVICE_MOUNTS], createRegionalServiceGuard(db, serviceConfig, optionalUser));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

app.use('/uploads', createVideoMediaGuard(db, playbackConfig, 'uploads', optionalUser), storagePathGuard('uploads'),
  express.static(uploadsDir, { cacheControl: false, index: false, redirect: false, fallthrough: false, dotfiles: 'deny' }));

app.use('/media', createVideoMediaGuard(db, playbackConfig, 'media', optionalUser), storagePathGuard('transcoded'),
  express.static(mediaDir, { cacheControl: false, index: false, redirect: false, fallthrough: false, dotfiles: 'deny' }));

app.use('/bug-media', async (req, res, next) => {
  try {
    const publicPath = `/bug-media${req.path.startsWith('/') ? req.path : `/${req.path}`}`;
    const bug = db.prepare('SELECT reporter_id FROM bug_reports WHERE screenshot_url=? LIMIT 1').get(publicPath) as any;
    if (!bug) return res.status(404).end();
    const user = await optionalUser(req);
    if (!user || (user.id !== bug.reporter_id && user.role !== 'admin')) return res.status(404).end();
    next();
  } catch (error) { next(error); }
}, storagePathGuard('bug-reports'), express.static(bugMediaDir, { maxAge: '15m', index:false, redirect:false, fallthrough: false, dotfiles: 'deny' }));

// Profile avatars and banners are public media by design, but uploads are still
// validated and only writable by the authenticated profile owner.
app.use('/profile-media', storagePathGuard('profile-media'), express.static(profileMediaDir, { maxAge: '1d', index:false, redirect:false, fallthrough: false, dotfiles: 'deny' }));

const authLimit = rateLimit({ windowMs: 60_000, limit: 12, standardHeaders: 'draft-8', legacyHeaders: false });
const phoneSmsLimit = rateLimit({ windowMs: 60 * 60_000, limit: 15, standardHeaders: 'draft-8', legacyHeaders: false });
const phoneRegionService = createPhoneRegionService({
  db, provider: createTwilioPhoneProvider(), fingerprintSecret: process.env.PHONE_HASH_SECRET
});

const writeLimit = rateLimit({ windowMs: 60_000, limit: 45, standardHeaders: 'draft-8', legacyHeaders: false });
const uploadLimit = rateLimit({ windowMs: 60 * 60_000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false });
const uploadChunkLimit = rateLimit({ windowMs: 15 * 60_000, limit: 600, standardHeaders: 'draft-8', legacyHeaders: false });
const bugReportLimit = rateLimit({ windowMs: 60 * 60_000, limit: 5, standardHeaders: 'draft-8', legacyHeaders: false });

function originGuard(req: Request, res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

  const origin = req.get('origin');
  if (!origin) return next(); // CLI/local scripts have no Origin header.

  try {
    // Same-origin requests remain valid even behind a reverse proxy that
    // preserves the public Host header.
    if (new URL(origin).host === req.get('host')) return next();
  } catch {
    return res.status(403).json({ error: 'Некорректный Origin запроса' });
  }

  if (allowedOrigins.has(origin) || isDevelopmentOriginAllowed(origin)) return next();

  console.warn(`[security] blocked origin: ${origin} ${req.method} ${req.originalUrl}`);
  return res.status(403).json({ error: 'Origin запроса не разрешён' });
}
app.use(originGuard);


function audit(actorId: string, action: string, targetType: string, targetId: string, metadata: unknown = {}) {
  db.prepare('INSERT INTO audit_logs (id,actor_id,action,target_type,target_id,metadata,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(uid(), actorId, action, targetType, targetId, JSON.stringify(metadata), now());
}

function hydrateVideo(video: any) {
  return video ? { ...video, tags: getVideoTags(video.id) } : video;
}
function hydrateVideos(rows: any[]) {
  return rows.map(hydrateVideo);
}


type BugClientContext = {
  deviceType: string;
  os: string;
  browser: string;
  platform: string;
  screen: string;
  viewport: string;
  language: string;
  timezone: string;
  userAgent: string;
};

function normalizeBugClientContext(input: unknown, requestUserAgent = ''): BugClientContext {
  const parsed = z.object({
    deviceType: z.string().max(32).optional(),
    os: z.string().max(80).optional(),
    browser: z.string().max(80).optional(),
    platform: z.string().max(80).optional(),
    screen: z.string().max(40).optional(),
    viewport: z.string().max(40).optional(),
    language: z.string().max(40).optional(),
    timezone: z.string().max(80).optional(),
    userAgent: z.string().max(500).optional()
  }).safeParse(input);

  const value = parsed.success ? parsed.data : {};
  return {
    deviceType: cleanText(value.deviceType || 'unknown', 32),
    os: cleanText(value.os || 'unknown', 80),
    browser: cleanText(value.browser || 'unknown', 80),
    platform: cleanText(value.platform || '', 80),
    screen: cleanText(value.screen || '', 40),
    viewport: cleanText(value.viewport || '', 40),
    language: cleanText(value.language || '', 40),
    timezone: cleanText(value.timezone || '', 80),
    // Trust the HTTP header for the raw UA. Client-provided UA is used only as a fallback.
    userAgent: cleanText(requestUserAgent || value.userAgent || '', 500)
  };
}

function parseBugClientContext(raw: unknown): BugClientContext {
  try {
    return normalizeBugClientContext(typeof raw === 'string' ? JSON.parse(raw) : raw);
  } catch {
    return normalizeBugClientContext({});
  }
}

function hydrateBugReport(row: any) {
  if (!row) return row;
  return { ...row, client_context: parseBugClientContext(row.client_context) };
}


function bugEvents(bugId: string) {
  return db.prepare(`
    SELECT e.*,u.display_name actor_name,u.username actor_username
    FROM bug_report_events e
    LEFT JOIN users u ON u.id=e.actor_id
    WHERE e.bug_report_id=?
    ORDER BY e.created_at ASC
  `).all(bugId);
}

function addBugEvent(options: {
  bugId: string;
  actorId?: string | null;
  eventType: string;
  fromStatus?: string;
  toStatus?: string;
  message?: string;
  createdAt?: string;
}) {
  db.prepare(`INSERT INTO bug_report_events (id,bug_report_id,actor_id,event_type,from_status,to_status,message,created_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run(uid(), options.bugId, options.actorId || null, options.eventType, options.fromStatus || '', options.toStatus || '', cleanText(options.message || '', 4000), options.createdAt || now());
}

function parseTags(raw: unknown, fallback = false) {
  if (raw === undefined && fallback) return [process.env.DEFAULT_VIDEO_TAG || 'NekoStream'];
  const parts = Array.isArray(raw) ? raw.map(String) : String(raw ?? '').split(',');
  return [...new Set(parts.map(value => cleanText(value, 40)).filter(value => value.length >= 1))].slice(0, 12);
}

function assertCategory(name: string) {
  const row = db.prepare('SELECT name FROM categories WHERE active=1 AND name=? COLLATE NOCASE').get(name) as any;
  if (!row) throw new Error('Такой категории нет или она отключена');
  return row.name as string;
}

function safeUploadExtension(file: Express.Multer.File) {
  const original = extname(file.originalname).toLowerCase();
  if (file.fieldname === 'video') {
    if (file.mimetype === 'video/mp4') return '.mp4';
    if (file.mimetype === 'video/webm') return '.webm';
    if (['application/x-mpegURL', 'application/vnd.apple.mpegurl'].includes(file.mimetype)) return '.m3u8';
    if (file.mimetype === 'application/octet-stream' && ['.mp4', '.webm', '.m3u8'].includes(original)) return original;
    return '.bin';
  }
  if (file.mimetype === 'image/png') return '.png';
  if (file.mimetype === 'image/webp') return '.webp';
  return '.jpg';
}

app.get('/api/health', (_req, res) => res.json({
  ok: true,
  service: 'NekoStream API',
  version: APP_VERSION,
  workers: Number(process.env.TRANSCODE_WORKERS || 1)
}));

app.get('/api/region/status', (_req, res) => {
  const { enforcementActive, region, effectiveMode } = regionalServiceStatus(db, serviceConfig);
  res.set('Cache-Control','private, no-store').json({enforcementActive,region,effectiveMode});
});

app.get('/api/meta/categories', (_req, res) => {
  const categories = db.prepare('SELECT id,slug,name,description FROM categories WHERE active=1 ORDER BY sort_order,name').all();
  res.json({ categories, defaultTag: process.env.DEFAULT_VIDEO_TAG || 'NekoStream' });
});
app.get('/api/tags/suggest', (req, res) => {
  const q = `%${cleanText(String(req.query.q || ''), 40)}%`;
  const tags = db.prepare(`
    SELECT t.id,t.name,t.slug,COUNT(vt.video_id) usage_count
    FROM tags t LEFT JOIN video_tags vt ON vt.tag_id=t.id
    WHERE t.name LIKE ? COLLATE NOCASE
    GROUP BY t.id ORDER BY usage_count DESC,t.name LIMIT 20
  `).all(q);
  res.json({ tags });
});

registerAuthRoutes(app, { db, now, uid, publicUser, optionalUser, signUser, setAuthCookie, authLimit });

registerIdentityRoutes(app, { db, phoneRegionService, requireAuth, phoneSmsLimit, writeLimit });

registerVideosRoutes(app, { db, optionalUser, discoveryConfig, discoveryPredicate, playbackConfig, hydrateVideo, hydrateVideos });

registerViewsRoutes(app, { db, optionalUser, now, uid, writeLimit });

registerSocialRoutes(app, { db, requireAuth, writeLimit, now, notify });

registerCommentsRoutes(app, { db, optionalUser, requireAuth, writeLimit, now, uid, notify });

// USER CENTER / PROFILE / LIBRARY
function libraryQuery(table: string) {
  return `${videoSelect} JOIN ${table} l ON l.video_id=v.id WHERE l.user_id=? ORDER BY l.created_at DESC`;
}
app.get('/api/me/favorites', requireAuth, (req, res) => res.json({ videos: hydrateVideos(db.prepare(libraryQuery('favorites')).all((req as any).user.id) as any[]) }));
app.get('/api/me/watch-later', requireAuth, (req, res) => res.json({ videos: hydrateVideos(db.prepare(libraryQuery('watch_later')).all((req as any).user.id) as any[]) }));
app.get('/api/me/history', requireAuth, (req, res) => res.json({ videos: hydrateVideos(db.prepare(`${videoSelect} JOIN history h ON h.video_id=v.id WHERE h.user_id=? ORDER BY h.last_watched_at DESC`).all((req as any).user.id) as any[]) }));

app.get('/api/me/following', requireAuth, (req, res) => {
  const user = (req as any).user;
  const creators = db.prepare(`
    SELECT u.id,u.username,u.display_name,u.avatar_url,u.bio,
      (SELECT COUNT(*) FROM follows f2 WHERE f2.creator_id=u.id) followers
    FROM follows f JOIN users u ON u.id=f.creator_id
    WHERE f.follower_id=? ORDER BY f.created_at DESC
  `).all(user.id);
  res.json({ creators });
});

app.get('/api/me/summary', requireAuth, (req, res) => {
  const user = (req as any).user;
  const scalar = (sql: string, ...params: any[]) => Number((db.prepare(sql).get(...params) as any)?.c || 0);
  res.json({
    user,
    counts: {
      notifications: scalar('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read_at IS NULL', user.id),
      playlists: scalar('SELECT COUNT(*) c FROM playlists WHERE owner_id=?', user.id),
      favorites: scalar('SELECT COUNT(*) c FROM favorites WHERE user_id=?', user.id),
      watchLater: scalar('SELECT COUNT(*) c FROM watch_later WHERE user_id=?', user.id),
      history: scalar('SELECT COUNT(*) c FROM history WHERE user_id=?', user.id),
      following: scalar('SELECT COUNT(*) c FROM follows WHERE follower_id=?', user.id),
      followers: scalar('SELECT COUNT(*) c FROM follows WHERE creator_id=?', user.id),
      videos: scalar('SELECT COUNT(*) c FROM videos WHERE creator_id=?', user.id),
      messages: scalar(`SELECT COUNT(*) c FROM messages m JOIN conversation_members cm ON cm.conversation_id=m.conversation_id WHERE cm.user_id=? AND (cm.last_read_at IS NULL OR m.created_at>cm.last_read_at) AND m.sender_id<>?`, user.id, user.id)
    }
  });
});

const profileMediaUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 1, fields: 4 },
  fileFilter: (_req, file, callback) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      callback(new Error('Изображение профиля должно быть JPEG, PNG или WebP'));
      return;
    }
    callback(null, true);
  }
});

app.post('/api/me/profile-media/:kind', uploadLimit, requireAuth, profileMediaUpload.single('image'), async (req, res) => {
  try {
    const user = (req as any).user;
    const kind = routeParam(req, 'kind');
    if (!['avatar', 'banner'].includes(kind)) return res.status(400).json({ error: 'Неизвестный тип изображения профиля' });
    if (!req.file?.buffer?.length) return res.status(400).json({ error: 'Выбери изображение' });
    if (!looksLikeImageBuffer(req.file.buffer)) return res.status(400).json({ error: 'Файл не похож на JPEG, PNG или WebP' });

    const ext = req.file.mimetype === 'image/png' ? '.png' : req.file.mimetype === 'image/jpeg' ? '.jpg' : '.webp';
    const fileName = `${kind}-${Date.now()}-${uid()}${ext}`;
    await storage.write('profile-media',[user.id,fileName],req.file.buffer,true);
    res.status(201).json({ url: storage.publicUrl('profile-media',user.id,fileName) });
  } catch (error) { fail(res, error); }
});

function removeOldProfileMedia(url: string, userId: string) {
  const prefix = `/profile-media/${userId}/`;
  if (!url?.startsWith(prefix)) return;
  try {
    const key=storageKeyFromUrl('profile-media',url);
    if(key.length!==2 || key[0]!==userId) return;
    const path=storage.localPath('profile-media',...key);
    if(existsSync(path)) rmSync(path,{force:true});
  } catch { /* Invalid legacy URL: do not delete another file. */ }
}

app.patch('/api/me/profile', writeLimit, requireAuth, (req, res) => {
  try {
    const user = (req as any).user;
    const data = z.object({
      displayName: z.string().min(2).max(40),
      bio: z.string().max(500).default(''),
      avatarUrl: z.string().max(1000).optional().default(''),
      bannerUrl: z.string().max(1000).optional().default(''),
      commentNameMode: z.enum(['display_name', 'username']).default('display_name')
    }).parse(req.body);
    for (const value of [data.avatarUrl, data.bannerUrl]) if (value) {
      if (value.startsWith('/profile-media/')) continue;
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Некорректный адрес изображения профиля');
    }
    const previous = db.prepare('SELECT avatar_url,banner_url FROM users WHERE id=?').get(user.id) as any;
    db.prepare('UPDATE users SET display_name=?,bio=?,avatar_url=?,banner_url=?,comment_name_mode=? WHERE id=?')
      .run(cleanText(data.displayName, 40), cleanText(data.bio, 500), data.avatarUrl, data.bannerUrl, data.commentNameMode, user.id);
    if (previous?.avatar_url && previous.avatar_url !== data.avatarUrl) removeOldProfileMedia(previous.avatar_url, user.id);
    if (previous?.banner_url && previous.banner_url !== data.bannerUrl) removeOldProfileMedia(previous.banner_url, user.id);
    res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(user.id)) });
  } catch (error) { fail(res, error); }
});

app.get('/api/me/notifications', requireAuth, (req, res) => {
  const user = (req as any).user;
  const rows = db.prepare(`
    SELECT n.*,u.display_name actor_name,u.username actor_username,u.avatar_url actor_avatar,
           v.title video_title,v.thumbnail_url video_thumbnail
    FROM notifications n
    LEFT JOIN users u ON u.id=n.actor_id
    LEFT JOIN videos v ON n.target_type='video' AND v.id=n.target_id
    WHERE n.user_id=?
    ORDER BY n.created_at DESC
    LIMIT 100
  `).all(user.id) as any[];
  const notifications = rows.map(row => {
    let context: Record<string, unknown> = {};
    try { context = row.context_json ? JSON.parse(row.context_json) : {}; } catch { context = {}; }
    return { ...row, context };
  });
  res.json({ notifications });
});
app.post('/api/me/notifications/read', writeLimit, requireAuth, (req, res) => {
  const user = (req as any).user;
  const ids = z.object({ ids: z.array(z.string()).max(100).optional() }).parse(req.body).ids;
  if (ids?.length) {
    const stmt = db.prepare('UPDATE notifications SET read_at=COALESCE(read_at,?) WHERE id=? AND user_id=?');
    for (const id of ids) stmt.run(now(), id, user.id);
  } else db.prepare('UPDATE notifications SET read_at=COALESCE(read_at,?) WHERE user_id=?').run(now(), user.id);
  res.json({ ok: true });
});

registerPlaylistsRoutes(app, { db, optionalUser, requireAuth, writeLimit, now, uid, hydrateVideos, discoveryPredicate });

registerStreamsRoutes(app, { db, requireAuth, writeLimit, now, uid });

// UPLOAD / STUDIO
const videoUploadStorage = multer.diskStorage({
  destination: uploadsDir,
  filename: (_req, file, callback) => callback(null, `${Date.now()}-${uid()}${safeUploadExtension(file)}`)
});
const upload = multer({
  storage: videoUploadStorage,
  limits: { fileSize: MAX_VIDEO_UPLOAD_BYTES, files: 2, fields: 20 },
  fileFilter: (_req, file, callback) => {
    const videoMimes = ['video/mp4', 'video/webm', 'application/x-mpegURL', 'application/vnd.apple.mpegurl', 'application/octet-stream'];
    const imageMimes = ['image/jpeg', 'image/png', 'image/webp'];
    const ok = file.fieldname === 'video' ? videoMimes.includes(file.mimetype) : imageMimes.includes(file.mimetype);

    if (!ok) {
      callback(new Error('Недопустимый тип файла'));
      return;
    }

    callback(null, true);
  }
});

const bugScreenshotStorage = multer.diskStorage({
  destination: bugMediaDir,
  filename: (_req, file, callback) => callback(null, `${Date.now()}-${uid()}${safeUploadExtension(file)}`)
});
const bugScreenshotUpload = multer({
  storage: bugScreenshotStorage,
  limits: { fileSize: 6 * 1024 * 1024, files: 1, fields: 30 },
  fileFilter: (_req, file, callback) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      callback(new Error('Скриншот должен быть JPEG, PNG или WebP'));
      return;
    }
    callback(null, true);
  }
});

function queueQuota(req: Request, res: Response, next: NextFunction) {
  const user = (req as any).user;
  const count = Number((db.prepare(`SELECT COUNT(*) c FROM processing_jobs WHERE creator_id=? AND status IN ('queued','processing')`).get(user.id) as any).c || 0);
  if (count >= 5) return res.status(429).json({ error: 'У вас уже 5 видео в очереди/обработке. Дождитесь хотя бы одного результата.' });
  next();
}

const uploadThumbnail = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1, fields: 5 },
  fileFilter: (_req, file, callback) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      callback(new Error('Обложка должна быть JPEG, PNG или WebP'));
      return;
    }
    callback(null, true);
  }
});

function safeVideoExtensionFromMetadata(fileName: string, mimeType: string) {
  const original = extname(fileName).toLowerCase();
  if (mimeType === 'video/mp4') return '.mp4';
  if (mimeType === 'video/webm') return '.webm';
  if (['application/x-mpegURL', 'application/vnd.apple.mpegurl'].includes(mimeType)) return '.m3u8';
  if (mimeType === 'application/octet-stream' && ['.mp4', '.webm', '.m3u8'].includes(original)) return original;
  throw new Error('Допустимы MP4, WebM или HLS');
}

function uploadSessionRow(id: string, userId: string) {
  const row = db.prepare('SELECT * FROM upload_sessions WHERE id=? AND user_id=?').get(id, userId) as any;
  if (!row) return null;

  if (['uploading', 'assembling'].includes(row.status)) {
    const tempPath = storage.localPath('upload-sessions',row.temp_name);
    const actualSize = existsSync(tempPath) ? statSync(tempPath).size : 0;
    if (actualSize !== Number(row.received_bytes || 0)) {
      db.prepare('UPDATE upload_sessions SET received_bytes=?,updated_at=? WHERE id=?').run(actualSize, now(), row.id);
      row.received_bytes = actualSize;
    }
  }

  return row;
}

function publicUploadSession(row: any) {
  return {
    id: row.id,
    fileName: row.file_name,
    fileSize: Number(row.file_size || 0),
    mimeType: row.mime_type,
    receivedBytes: Number(row.received_bytes || 0),
    status: row.status,
    videoId: row.video_id || null,
    error: row.error || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function uploadSessionOwner(req: Request, res: Response, next: NextFunction) {
  const user = (req as any).user;
  // Do not stat the file here: an in-flight chunk may be partially written.
  // Routes acquire the session lock before reading or mutating upload state.
  const row = db.prepare('SELECT id FROM upload_sessions WHERE id=? AND user_id=?')
    .get(routeParam(req, 'id'), user.id);
  if (!row) return res.status(404).json({ error: 'Сессия загрузки не найдена' });
  next();
}

async function cleanupStaleUploadSessions() {
  const cutoff = new Date(Date.now() - UPLOAD_SESSION_TTL_MS).toISOString();
  const candidates = db.prepare('SELECT id FROM upload_sessions WHERE updated_at < ?')
    .all(cutoff) as Array<{ id: string }>;

  for (const candidate of candidates) {
    await withUploadSessionLock(candidate.id, () => {
      // Re-read after waiting: an active request may have refreshed updated_at.
      const row = db.prepare('SELECT * FROM upload_sessions WHERE id=? AND updated_at < ?')
        .get(candidate.id, cutoff) as any;
      if (!row) return;
      if (row.status !== 'completed') {
        for (const name of [row.temp_name, row.thumbnail_temp_name]) {
          if (!name) continue;
          const path = storage.localPath('upload-sessions',name);
          if (existsSync(path)) rmSync(path, { force: true });
        }
      }
      db.prepare('DELETE FROM upload_sessions WHERE id=?').run(row.id);
    });
  }
}

function scheduleUploadCleanup() {
  void cleanupStaleUploadSessions()
    .catch(error => console.error('[upload] Не удалось очистить старые загрузки:', error));
}
scheduleUploadCleanup();
const uploadCleanupTimer = setInterval(scheduleUploadCleanup, 60 * 60 * 1000);
uploadCleanupTimer.unref();

app.post('/api/studio/upload-sessions', uploadLimit, writeLimit, requireAuth, (req, res) => {
  try {
    const user = (req as any).user;
    const active = Number((db.prepare(`SELECT COUNT(*) c FROM upload_sessions WHERE user_id=? AND status IN ('uploading','assembling')`).get(user.id) as any).c || 0);
    if (active >= 3) return res.status(429).json({ error: 'У вас уже 3 незавершённые загрузки. Завершите или отмените одну из них.' });

    const data = z.object({
      fileName: z.string().min(1).max(255),
      fileSize: z.number().int().positive().max(MAX_VIDEO_UPLOAD_BYTES),
      mimeType: z.string().min(1).max(120),
      title: z.string().min(3).max(140),
      description: z.string().max(10_000).default(''),
      category: z.string().min(1).max(40),
      visibility: z.enum(['public', 'unlisted', 'private']).default('public'),
      tags: z.array(z.string().max(40)).max(12).default([])
    }).parse(req.body);

    safeVideoExtensionFromMetadata(data.fileName, data.mimeType);
    const category = assertCategory(data.category);
    const id = uid();
    const tempName = `${id}.part`;
    const stamp = now();
    storage.write('upload-sessions',[tempName],Buffer.alloc(0),true)
      .then(() => {
        db.prepare(`INSERT INTO upload_sessions (
          id,user_id,file_name,file_size,mime_type,temp_name,thumbnail_temp_name,received_bytes,
          title,description,category,visibility,tags,status,created_at,updated_at
        ) VALUES (?,?,?,?,?,?,?,0,?,?,?,?,?,'uploading',?,?)`).run(
          id, user.id, cleanText(data.fileName, 255), data.fileSize, data.mimeType, tempName, '',
          cleanText(data.title, 140), cleanText(data.description), category, data.visibility,
          JSON.stringify(parseTags(data.tags)), stamp, stamp
        );
        const row = uploadSessionRow(id, user.id);
        res.status(201).json(publicUploadSession(row));
      })
      .catch(error => fail(res, error));
  } catch (error) {
    fail(res, error);
  }
});

app.get('/api/studio/upload-sessions/:id', requireAuth, uploadSessionOwner, async (req, res) => {
  try {
    const id = routeParam(req, 'id');
    await withUploadSessionLock(id, () => {
      const row = uploadSessionRow(id, (req as any).user.id);
      if (!row) return res.status(404).json({ error: 'Сессия загрузки не найдена' });
      return res.json(publicUploadSession(row));
    });
  } catch (error) { fail(res, error); }
});

app.patch('/api/studio/upload-sessions/:id', writeLimit, requireAuth, uploadSessionOwner, async (req, res) => {
  try {
    const id = routeParam(req, 'id');
    await withUploadSessionLock(id, () => {
      const row = uploadSessionRow(id, (req as any).user.id);
      if (!row) return res.status(404).json({ error: 'Сессия загрузки не найдена' });
      if (row.status !== 'uploading') return res.status(409).json({ error: 'Метаданные можно менять только пока файл загружается' });
      const data = z.object({
        title: z.string().min(3).max(140),
        description: z.string().max(10_000).default(''),
        category: z.string().min(1).max(40),
        visibility: z.enum(['public', 'unlisted', 'private']),
        tags: z.array(z.string().max(40)).max(12).default([])
      }).parse(req.body);
      const category = assertCategory(data.category);
      db.prepare(`UPDATE upload_sessions SET title=?,description=?,category=?,visibility=?,tags=?,updated_at=? WHERE id=?`)
        .run(cleanText(data.title, 140), cleanText(data.description), category, data.visibility, JSON.stringify(parseTags(data.tags)), now(), row.id);
      return res.json(publicUploadSession(uploadSessionRow(row.id, row.user_id)));
    });
  } catch (error) { fail(res, error); }
});

app.post('/api/studio/upload-sessions/:id/thumbnail', writeLimit, requireAuth, uploadSessionOwner, uploadThumbnail.single('thumbnail'), async (req, res) => {
  try {
    const id = routeParam(req, 'id');
    await withUploadSessionLock(id, async () => {
      const row = uploadSessionRow(id, (req as any).user.id);
      if (!row) return res.status(404).json({ error: 'Сессия загрузки не найдена' });
      if (row.status !== 'uploading') return res.status(409).json({ error: 'Обложку можно менять только пока файл загружается' });
      const file = req.file;
      if (!file) return res.status(400).json({ error: 'Файл обложки не передан' });

      const extension = file.mimetype === 'image/png' ? '.png' : file.mimetype === 'image/webp' ? '.webp' : '.jpg';
      const name = `${row.id}-thumb-${uid()}${extension}`;
      const path = storage.localPath('upload-sessions',name);
      await storage.write('upload-sessions',[name],file.buffer,true);
      if (!looksLikeImage(path)) {
        rmSync(path, { force: true });
        return res.status(400).json({ error: 'Обложка не похожа на JPEG, PNG или WebP' });
      }

      if (row.thumbnail_temp_name) {
        const oldPath = storage.localPath('upload-sessions',row.thumbnail_temp_name);
        if (existsSync(oldPath)) rmSync(oldPath, { force: true });
      }
      db.prepare('UPDATE upload_sessions SET thumbnail_temp_name=?,updated_at=? WHERE id=?').run(name, now(), row.id);
      return res.json({ ok: true });
    });
  } catch (error) { fail(res, error); }
});

app.put(
  '/api/studio/upload-sessions/:id/chunk',
  uploadChunkLimit,
  requireAuth,
  uploadSessionOwner,
  express.raw({ type: 'application/octet-stream', limit: UPLOAD_CHUNK_BYTES + 1024 }),
  async (req, res) => {
    try {
      const sessionId = routeParam(req, 'id');
      const user = (req as any).user;
      const result = await storeUploadChunk({
        sessionId,
        offset: Number(req.get('x-upload-offset')),
        chunk: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        maxChunkBytes: UPLOAD_CHUNK_BYTES,
        // The helper reloads this *under* the session lock, so the offset
        // cannot be validated against a stale row.
        loadSession: () => db.prepare('SELECT * FROM upload_sessions WHERE id=? AND user_id=?')
          .get(sessionId, user.id) as any,
        filePath: row => storage.localPath('upload-sessions',row.temp_name),
        saveProgress: bytes => {
          db.prepare(`UPDATE upload_sessions SET received_bytes=?,updated_at=? WHERE id=? AND user_id=? AND status='uploading'`)
            .run(bytes, now(), sessionId, user.id);
        }
      });
      if (result.kind === 'completed') return res.json(publicUploadSession(result.session));
      return res.json({
        id: result.id, receivedBytes: result.receivedBytes,
        fileSize: result.fileSize, complete: result.complete
      });
    } catch (error) {
      if (error instanceof ChunkUploadError) {
        return res.status(error.status).json({
          error: error.message,
          ...(error.expectedOffset === undefined ? {} : { expectedOffset: error.expectedOffset })
        });
      }
      // Filesystem failures must not leak local server paths to the client.
      console.error('[upload] Ошибка записи чанка:', error);
      return res.status(500).json({ error: 'Ошибка сохранения блока. Повтори загрузку — прогресс восстановится с диска.' });
    }
  }
);

app.delete('/api/studio/upload-sessions/:id', writeLimit, requireAuth, uploadSessionOwner, async (req, res) => {
  try {
    const id = routeParam(req, 'id');
    await withUploadSessionLock(id, () => {
      const row = uploadSessionRow(id, (req as any).user.id);
      if (!row) return res.status(404).json({ error: 'Сессия загрузки не найдена' });
      if (row.status === 'completed') return res.status(409).json({ error: 'Завершённую загрузку отменить нельзя' });
      for (const name of [row.temp_name, row.thumbnail_temp_name]) {
        if (!name) continue;
        const path = storage.localPath('upload-sessions',name);
        if (existsSync(path)) rmSync(path, { force: true });
      }
      db.prepare(`UPDATE upload_sessions SET status='cancelled',updated_at=? WHERE id=?`).run(now(), row.id);
      return res.json({ ok: true });
    });
  } catch (error) { fail(res, error); }
});

app.post('/api/studio/upload-sessions/:id/complete', uploadLimit, writeLimit, requireAuth, uploadSessionOwner, queueQuota, async (req, res) => {
  const sessionId = routeParam(req, 'id');
  await withUploadSessionLock(sessionId, async () => {
    const row = uploadSessionRow(sessionId, (req as any).user.id);
  if (!row) return res.status(404).json({ error: 'Сессия загрузки не найдена' });
  if (row.status === 'completed' && row.video_id) return res.json({ id: row.video_id, status: 'processing', resumed: true });
  if (row.status !== 'uploading') return res.status(409).json({ error: `Загрузка находится в состоянии ${row.status}` });

  const tempPath = storage.localPath('upload-sessions',row.temp_name);
  const actualSize = existsSync(tempPath) ? statSync(tempPath).size : 0;
  if (actualSize !== Number(row.file_size)) {
    db.prepare('UPDATE upload_sessions SET received_bytes=?,updated_at=? WHERE id=?').run(actualSize, now(), row.id);
    return res.status(409).json({ error: 'Файл загружен не полностью', receivedBytes: actualSize, fileSize: Number(row.file_size) });
  }
  if (!looksLikeVideo(tempPath)) return res.status(400).json({ error: 'Содержимое файла не похоже на поддерживаемое видео MP4/WebM/HLS' });

  const extension = safeVideoExtensionFromMetadata(row.file_name, row.mime_type);
  const finalVideoName = `${Date.now()}-${uid()}${extension}`;
  const finalVideoPath = storage.localPath('uploads',finalVideoName);
  let finalThumbName = '';
  let finalThumbPath = '';
  const thumbnailTempPath = row.thumbnail_temp_name ? storage.localPath('upload-sessions',row.thumbnail_temp_name) : '';

  try {
    db.prepare(`UPDATE upload_sessions SET status='assembling',updated_at=? WHERE id=?`).run(now(), row.id);
    await storage.move('upload-sessions',[row.temp_name],'uploads',[finalVideoName]);

    if (thumbnailTempPath && existsSync(thumbnailTempPath)) {
      if (!looksLikeImage(thumbnailTempPath)) throw new Error('Обложка повреждена или имеет неподдерживаемый формат');
      const thumbExt = extname(row.thumbnail_temp_name).toLowerCase();
      finalThumbName = `${Date.now()}-${uid()}${['.png', '.webp'].includes(thumbExt) ? thumbExt : '.jpg'}`;
      finalThumbPath = storage.localPath('uploads',finalThumbName);
      await storage.move('upload-sessions',[row.thumbnail_temp_name],'uploads',[finalThumbName]);
    }

    const user = (req as any).user;
    const id = uid();
    const jobId = uid();
    const stamp = now();
    const sourceUrl = storage.publicUrl('uploads',finalVideoName);
    let tags: string[] = [];
    try { tags = parseTags(JSON.parse(row.tags || '[]'), true); } catch { tags = parseTags(undefined, true); }

    let transactionOpen = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      transactionOpen = true;
      db.prepare(`INSERT INTO videos (
        id,creator_id,title,description,video_url,thumbnail_url,category,visibility,status,published_at,created_at,
        original_video_url,hls_master_url,processing_progress,processing_stage,updated_at,thumbnail_source
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, user.id, cleanText(row.title, 140), cleanText(row.description), sourceUrl,
        finalThumbName ? storage.publicUrl('uploads',finalThumbName) : '/video-placeholder.svg',
        row.category, row.visibility, 'processing', stamp, stamp,
        sourceUrl, '', 0, 'queued', stamp, finalThumbName ? 'upload' : 'auto'
      );
      setVideoTags(id, tags, 'user');
      db.prepare(`INSERT INTO processing_jobs (id,video_id,creator_id,type,status,stage,progress,priority,attempts,queued_at) VALUES (?,?,?,'transcode','queued','queued',0,0,0,?)`)
        .run(jobId, id, user.id, stamp);
      db.prepare(`INSERT INTO processing_job_events (id,job_id,video_id,event_type,stage,progress,message,created_at) VALUES (?,?,?,?,?,?,?,?)`)
        .run(uid(), jobId, id, 'queued', 'queued', 0, 'Видео загружено и поставлено в очередь', stamp);
      notify(user.id, 'video_queued', `«${cleanText(row.title, 140)}» полностью загружено и поставлено в очередь обработки.`, { targetType: 'video', targetId: id });
      db.prepare(`UPDATE upload_sessions SET status='completed',video_id=?,received_bytes=?,updated_at=?,error=NULL WHERE id=?`)
        .run(id, actualSize, stamp, row.id);
      db.exec('COMMIT');
      transactionOpen = false;
    } catch (error) {
      if (transactionOpen) db.exec('ROLLBACK');
      throw error;
    }

    res.status(201).json({ id, jobId, status: 'processing', source: 'chunked', bytes: actualSize });
  } catch (error) {
    try {
      if (existsSync(finalVideoPath) && !existsSync(tempPath)) await storage.move('uploads',[finalVideoName],'upload-sessions',[row.temp_name]);
      if (finalThumbPath && existsSync(finalThumbPath) && thumbnailTempPath && !existsSync(thumbnailTempPath)) await storage.move('uploads',[finalThumbName],'upload-sessions',[row.thumbnail_temp_name]);
    } catch {}
    db.prepare(`UPDATE upload_sessions SET status='uploading',error=?,updated_at=? WHERE id=?`).run(cleanText(error instanceof Error ? error.message : 'Ошибка завершения загрузки', 1000), now(), row.id);
    fail(res, error);
  }
  });
});

app.post('/api/studio/videos', uploadLimit, writeLimit, requireAuth, queueQuota, upload.fields([{ name: 'video', maxCount: 1 }, { name: 'thumbnail', maxCount: 1 }]), (req, res) => {
  const files = req.files as Record<string, Express.Multer.File[]> | undefined;
  const videoFile = files?.video?.[0];
  const thumb = files?.thumbnail?.[0];
  const cleanup = () => {
    for (const file of [videoFile, thumb]) if (file?.path && existsSync(file.path)) rmSync(file.path, { force: true });
  };
  try {
    const user = (req as any).user;
    const data = z.object({
      title: z.string().min(3).max(140),
      description: z.string().max(10_000).default(''),
      category: z.string().min(1).max(40),
      visibility: z.enum(['public', 'unlisted', 'private']).default('public'),
      videoUrl: z.string().optional(),
      tags: z.string().max(1000).optional()
    }).parse(req.body);
    const category = assertCategory(data.category);
    if (videoFile && !looksLikeVideo(videoFile.path)) throw new Error('Содержимое видеофайла не совпадает с допустимым контейнером MP4/WebM/HLS. MIME-подмена не пройдёт.');
    if (thumb && !looksLikeImage(thumb.path)) throw new Error('Обложка не похожа на JPEG/PNG/WebP');

    let remoteUrl = data.videoUrl?.trim() || '';
    if (remoteUrl) {
      const parsed = new URL(remoteUrl);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('URL видео должен использовать http(s)');
    }
    const sourceUrl = videoFile ? storage.publicUrl('uploads',videoFile.filename) : remoteUrl;
    if (!sourceUrl) throw new Error('Добавь видеофайл или URL');

    const id = uid(); const t = now();
    const local = !!videoFile;
    let jobId: string | null = null;
    let transactionOpen = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      transactionOpen = true;
      db.prepare(`INSERT INTO videos (
        id,creator_id,title,description,video_url,thumbnail_url,category,visibility,status,published_at,created_at,
        original_video_url,hls_master_url,processing_progress,processing_stage,updated_at,thumbnail_source
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, user.id, cleanText(data.title, 140), cleanText(data.description), sourceUrl,
        thumb ? storage.publicUrl('uploads',thumb.filename) : '/video-placeholder.svg',
        category, data.visibility, local ? 'processing' : 'published', t, t,
        sourceUrl, '', local ? 0 : 100, local ? 'queued' : 'source-only', t, thumb ? 'upload' : 'auto'
      );

      const tags = parseTags(data.tags, true);
      setVideoTags(id, tags, 'user');

      if (local) {
        jobId = uid();
        db.prepare(`INSERT INTO processing_jobs (id,video_id,creator_id,type,status,stage,progress,priority,attempts,queued_at) VALUES (?,?,?,'transcode','queued','queued',0,0,0,?)`)
          .run(jobId, id, user.id, t);
        db.prepare(`INSERT INTO processing_job_events (id,job_id,video_id,event_type,stage,progress,message,created_at) VALUES (?,?,?,?,?,?,?,?)`)
          .run(uid(), jobId, id, 'queued', 'queued', 0, 'Видео принято и поставлено в очередь', t);
        notify(user.id, 'video_queued', `«${cleanText(data.title, 140)}» принято и поставлено в очередь обработки.`, { targetType: 'video', targetId: id });
      } else {
        const cleanTitle = cleanText(data.title, 140);
        notify(user.id, 'video_ready', `«${cleanTitle}» опубликовано как внешний источник.`, { targetType: 'video', targetId: id });
        const followers = db.prepare('SELECT follower_id FROM follows WHERE creator_id=?').all(user.id) as Array<{ follower_id: string }>;
        for (const follower of followers) {
          notify(follower.follower_id, 'new_video', `${user.display_name} (@${user.username}) выпустил «${cleanTitle}».`, { actorId: user.id, targetType: 'video', targetId: id });
        }
      }
      db.exec('COMMIT');
      transactionOpen = false;
    } catch (error) {
      if (transactionOpen) db.exec('ROLLBACK');
      throw error;
    }
    res.status(201).json({ id, jobId, status: local ? 'processing' : 'published', source: local ? 'local' : 'remote', bytes: videoFile?.size || null });
  } catch (error) {
    cleanup();
    fail(res, error);
  }
});

function studioJob(videoId: string) {
  const job = db.prepare(`SELECT id,status,stage,progress,error,technical_error,encoder_name,encoder_kind,fallback_used,cancel_requested,attempts,queued_at,started_at,completed_at FROM processing_jobs WHERE video_id=?`).get(videoId) as any;
  if (!job) return null;
  const history = db.prepare(`SELECT id,event_type,stage,progress,message,created_at FROM processing_job_events WHERE job_id=? ORDER BY created_at DESC LIMIT 40`).all(job.id) as any[];
  return { ...job, history: history.reverse() };
}

app.get('/api/studio/videos', requireAuth, (req, res) => {
  const rows = db.prepare(`${videoSelect}
    LEFT JOIN processing_jobs pj ON pj.video_id=v.id
    WHERE v.creator_id=? ORDER BY v.created_at DESC`).all((req as any).user.id) as any[];
  const videos = rows.map(video => {
    const job = studioJob(video.id);
    const queuePosition = job?.status === 'queued'
      ? Number((db.prepare(`SELECT COUNT(*) c FROM processing_jobs WHERE status='queued' AND (priority>? OR (priority=? AND queued_at<?))`).get(0, 0, job.queued_at) as any).c || 0) + 1
      : null;
    const thumbnailCandidates = db.prepare(`SELECT id,time_seconds,url,kind,created_at FROM video_thumbnail_candidates WHERE video_id=? ORDER BY time_seconds ASC`).all(video.id);
    return { ...hydrateVideo(video), job, queuePosition, thumbnailCandidates };
  });
  res.json({ videos });
});

app.get('/api/studio/videos/:id/thumbnails', requireAuth, (req, res) => {
  const user = (req as any).user;
  const videoId = routeParam(req, 'id');
  const video = db.prepare('SELECT id,title,thumbnail_url,thumbnail_source,thumbnail_time_seconds,original_video_url,video_url,duration_seconds FROM videos WHERE id=? AND creator_id=?').get(videoId, user.id) as any;
  if (!video) return res.status(404).json({ error: 'Видео не найдено' });
  const candidates = db.prepare(`SELECT id,time_seconds,url,kind,created_at FROM video_thumbnail_candidates WHERE video_id=? ORDER BY time_seconds ASC`).all(videoId);
  res.json({ video, candidates });
});

app.post('/api/studio/videos/:id/thumbnails/generate', uploadLimit, writeLimit, requireAuth, async (req, res) => {
  try {
    const user = (req as any).user;
    const videoId = routeParam(req, 'id');
    const video = db.prepare('SELECT id,creator_id,original_video_url,video_url,duration_seconds FROM videos WHERE id=? AND creator_id=?').get(videoId, user.id) as any;
    if (!video) return res.status(404).json({ error: 'Видео не найдено' });
    const activeJob = db.prepare(`SELECT 1 FROM processing_jobs WHERE video_id=? AND status IN ('queued','processing')`).get(videoId);
    if (activeJob) return res.status(409).json({ error: 'Дождись завершения текущей обработки, затем выбирай кадр обложки.' });
    const data = z.object({ timestamp: z.number().min(0), select: z.boolean().default(false) }).parse(req.body);
    const duration = Number(video.duration_seconds || 0);
    const timestamp = duration > 0 ? Math.min(data.timestamp, Math.max(0, duration - 0.1)) : data.timestamp;
    const candidate = await createVideoThumbnailCandidate(videoId, timestamp, data.select);
    res.status(201).json({ candidate, selected: data.select });
  } catch (error) { fail(res, error); }
});

app.patch('/api/studio/videos/:id/thumbnail', writeLimit, requireAuth, (req, res) => {
  try {
    const user = (req as any).user;
    const videoId = routeParam(req, 'id');
    const video = db.prepare('SELECT id FROM videos WHERE id=? AND creator_id=?').get(videoId, user.id) as any;
    if (!video) return res.status(404).json({ error: 'Видео не найдено' });
    const activeJob = db.prepare(`SELECT 1 FROM processing_jobs WHERE video_id=? AND status IN ('queued','processing')`).get(videoId);
    if (activeJob) return res.status(409).json({ error: 'Дождись завершения обработки перед сменой кадра.' });
    const data = z.object({ candidateId: z.string().min(1) }).parse(req.body);
    const candidate = db.prepare('SELECT * FROM video_thumbnail_candidates WHERE id=? AND video_id=?').get(data.candidateId, videoId) as any;
    if (!candidate) return res.status(404).json({ error: 'Кадр не найден' });
    db.prepare(`UPDATE videos SET thumbnail_url=?,thumbnail_source='video',thumbnail_time_seconds=?,updated_at=? WHERE id=?`)
      .run(candidate.url, Number(candidate.time_seconds || 0), now(), videoId);
    res.json({ ok: true, thumbnailUrl: candidate.url, timeSeconds: Number(candidate.time_seconds || 0) });
  } catch (error) { fail(res, error); }
});

app.post('/api/studio/processing/:id/cancel', writeLimit, requireAuth, (req, res) => {
  const user = (req as any).user;
  const jobId = routeParam(req, 'id');
  const job = db.prepare(`SELECT pj.*,v.title,v.moderation_state FROM processing_jobs pj JOIN videos v ON v.id=pj.video_id WHERE pj.id=? AND pj.creator_id=?`).get(jobId, user.id) as any;
  if (!job) return res.status(404).json({ error: 'Задание не найдено' });
  if (!['queued', 'processing'].includes(String(job.status))) return res.status(409).json({ error: 'Это задание уже нельзя отменить' });

  if (job.status === 'queued') {
    const stamp = now();
    db.prepare(`UPDATE processing_jobs SET status='cancelled',stage='cancelled',cancel_requested=0,completed_at=?,worker_id=NULL WHERE id=?`).run(stamp, job.id);
    const finalStatus = String(job.moderation_state || 'active') === 'removed' ? 'blocked' : 'published';
    db.prepare(`UPDATE videos SET video_url=original_video_url,status=?,processing_stage='cancelled',processing_error=NULL,updated_at=? WHERE id=?`).run(finalStatus, stamp, job.video_id);
    db.prepare(`INSERT INTO processing_job_events (id,job_id,video_id,event_type,stage,progress,message,created_at) VALUES (?,?,?,?,?,?,?,?)`)
      .run(uid(), job.id, job.video_id, 'cancelled', 'cancelled', Number(job.progress || 0), 'Задание отменено до запуска FFmpeg', stamp);
    notify(user.id, 'processing_warning', `Обработка «${job.title}» отменена. Исходник сохранён.`, { targetType: 'video', targetId: job.video_id });
    return res.json({ ok: true, status: 'cancelled' });
  }

  requestTranscodeCancel(job.id);
  res.status(202).json({ ok: true, status: 'cancelling' });
});

app.post('/api/studio/videos/:id/reprocess', uploadLimit, writeLimit, requireAuth, queueQuota, (req, res) => {
  try {
    const user = (req as any).user;
    const video = db.prepare('SELECT * FROM videos WHERE id=? AND creator_id=?').get(routeParam(req, 'id'), user.id) as any;
    if (!video) return res.status(404).json({ error: 'Видео не найдено' });
    const source = String(video.original_video_url || video.video_url || '');
    if (!source.startsWith('/uploads/')) return res.status(400).json({ error: 'Повторная обработка доступна только для локально загруженного исходника' });
    const sourcePath = storage.localPathFromUrl('uploads',source);
    if (!existsSync(sourcePath)) return res.status(409).json({ error: 'Исходный файл больше не найден в uploads' });

    const existing = db.prepare('SELECT * FROM processing_jobs WHERE video_id=?').get(video.id) as any;
    if (existing && ['queued', 'processing'].includes(existing.status)) return res.status(409).json({ error: 'Видео уже находится в очереди или обрабатывается' });

    const queuedAt = now();
    let jobId = existing?.id || uid();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (existing) {
        db.prepare(`UPDATE processing_jobs SET status='queued',stage='queued',progress=0,error=NULL,technical_error='',encoder_name='',encoder_kind='',fallback_used=0,cancel_requested=0,worker_id=NULL,started_at=NULL,completed_at=NULL,queued_at=? WHERE id=?`)
          .run(queuedAt, existing.id);
        db.prepare(`INSERT INTO processing_job_events (id,job_id,video_id,event_type,stage,progress,message,created_at) VALUES (?,?,?,?,?,?,?,?)`)
          .run(uid(), existing.id, video.id, 'retry', 'queued', 0, 'Автор повторно поставил видео в очередь', queuedAt);
      } else {
        db.prepare(`INSERT INTO processing_jobs (id,video_id,creator_id,type,status,stage,progress,priority,attempts,queued_at) VALUES (?,?,?,'transcode','queued','queued',0,0,0,?)`)
          .run(jobId, video.id, user.id, queuedAt);
        db.prepare(`INSERT INTO processing_job_events (id,job_id,video_id,event_type,stage,progress,message,created_at) VALUES (?,?,?,?,?,?,?,?)`)
          .run(uid(), jobId, video.id, 'retry', 'queued', 0, 'Автор поставил видео в очередь повторной обработки', queuedAt);
      }
      db.prepare(`UPDATE videos SET original_video_url=?,status='processing',processing_stage='queued',processing_progress=0,processing_error=NULL,updated_at=? WHERE id=?`)
        .run(source, queuedAt, video.id);
      notify(user.id, 'video_queued', `«${video.title}» повторно поставлено в очередь обработки.`, { targetType: 'video', targetId: video.id });
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    res.status(202).json({ ok: true, jobId });
  } catch (error) { fail(res, error); }
});

app.get('/api/studio/videos/:id/status', requireAuth, (req, res) => {
  const user = (req as any).user;
  const video = db.prepare('SELECT id,title,status,visibility,video_url,original_video_url,hls_master_url,thumbnail_url,processing_progress,processing_stage,processing_error,created_at FROM videos WHERE id=? AND creator_id=?').get(routeParam(req, 'id'), user.id) as any;
  if (!video) return res.status(404).json({ error: 'Видео не найдено' });
  const source = String(video.original_video_url || video.video_url || '');
  const local = source.startsWith('/uploads/');
  let stored: null | boolean = null; let fileBytes: null | number = null;
  if (local) {
    const filePath = storage.localPathFromUrl('uploads',source);
    stored = existsSync(filePath);
    if (stored) fileBytes = statSync(filePath).size;
  }
  const job = studioJob(video.id);
  const variants = db.prepare('SELECT height,width,bitrate,url FROM video_variants WHERE video_id=? ORDER BY height DESC').all(video.id);
  const queuePosition = job?.status === 'queued'
    ? Number((db.prepare(`SELECT COUNT(*) c FROM processing_jobs WHERE status='queued' AND queued_at<?`).get(job.queued_at) as any).c || 0) + 1
    : null;
  const ready = video.status === 'published' && (local ? stored === true : true);
  res.json({ ...video, source: local ? 'local' : 'remote', stored, fileBytes, ready, job, variants, queuePosition });
});

app.patch('/api/studio/videos/:id', writeLimit, requireAuth, (req, res) => {
  try {
    const user = (req as any).user;
    const existing = db.prepare('SELECT * FROM videos WHERE id=? AND creator_id=?').get(routeParam(req, 'id'), user.id) as any;
    if (!existing) return res.status(404).json({ error: 'Видео не найдено' });
    const data = z.object({
      title: z.string().min(3).max(140),
      description: z.string().max(10_000).default(''),
      category: z.string().min(1).max(40),
      visibility: z.enum(['public', 'unlisted', 'private']),
      tags: z.array(z.string().min(1).max(40)).max(12)
    }).parse(req.body);
    const category = assertCategory(data.category);
    db.prepare('UPDATE videos SET title=?,description=?,category=?,visibility=?,updated_at=? WHERE id=?')
      .run(cleanText(data.title, 140), cleanText(data.description), category, data.visibility, now(), routeParam(req, 'id'));
    setVideoTags(routeParam(req, 'id'), parseTags(data.tags), 'user');
    res.json({ video: hydrateVideo(db.prepare(videoSelect + ' WHERE v.id=?').get(routeParam(req, 'id'))) });
  } catch (error) { fail(res, error); }
});

app.get('/api/studio/transcoder', requireAuth, (_req, res) => res.json(getTranscoderRuntimeInfo()));

app.get('/api/studio/analytics', requireAuth, (req, res) => {
  const id = (req as any).user.id;
  const totals = db.prepare(`SELECT COUNT(*) videos,COALESCE(SUM(views),0) views,COALESCE(SUM(likes),0) likes,COALESCE(SUM(comments_count),0) comments FROM videos WHERE creator_id=?`).get(id);
  const watch = db.prepare(`SELECT COALESCE(SUM(vv.watch_seconds),0) watch_seconds,COALESCE(AVG(vv.completion),0) avg_completion FROM video_views vv JOIN videos v ON v.id=vv.video_id WHERE v.creator_id=?`).get(id);
  const followers = Number((db.prepare('SELECT COUNT(*) c FROM follows WHERE creator_id=?').get(id) as any).c || 0);
  const queue = db.prepare(`SELECT status,COUNT(*) c FROM processing_jobs WHERE creator_id=? GROUP BY status`).all(id);
  res.json({ totals: { ...(totals as any), ...(watch as any), followers }, queue });
});

app.get('/api/studio/videos/:id/analytics', requireAuth, (req, res) => {
  const user = (req as any).user;
  const video = db.prepare(`
    SELECT
      id,title,thumbnail_url,category,status,visibility,duration_seconds,
      views,likes,dislikes,favorites_count,comments_count,published_at,created_at
    FROM videos
    WHERE id=? AND creator_id=?
  `).get(routeParam(req, 'id'), user.id) as any;

  if (!video) return res.status(404).json({ error: 'Видео не найдено или принадлежит другому автору' });

  const sessions = db.prepare(`
    SELECT
      COUNT(*) AS sessions,
      COUNT(DISTINCT CASE WHEN counted=1 THEN viewer_key END) AS credited_viewers,
      COALESCE(SUM(watch_seconds),0) AS watch_seconds,
      COALESCE(AVG(watch_seconds),0) AS avg_watch_seconds,
      COALESCE(AVG(completion),0) AS avg_completion,
      COALESCE(MAX(watch_seconds),0) AS max_watch_seconds
    FROM video_views
    WHERE video_id=?
  `).get(video.id) as any;

  const daily = db.prepare(`
    SELECT
      substr(COALESCE(counted_at,created_at),1,10) AS day,
      SUM(CASE WHEN counted=1 THEN 1 ELSE 0 END) AS views,
      COUNT(DISTINCT CASE WHEN counted=1 THEN viewer_key END) AS viewers,
      COALESCE(SUM(watch_seconds),0) AS watch_seconds
    FROM video_views
    WHERE
      video_id=?
      AND datetime(COALESCE(counted_at,created_at)) >= datetime('now','-6 days')
    GROUP BY day
    ORDER BY day ASC
  `).all(video.id);

  res.json({
    video,
    summary: {
      public_views: Number(video.views || 0),
      credited_viewers: Number(sessions.credited_viewers || 0),
      sessions: Number(sessions.sessions || 0),
      watch_seconds: Number(sessions.watch_seconds || 0),
      avg_watch_seconds: Number(sessions.avg_watch_seconds || 0),
      avg_completion: Number(sessions.avg_completion || 0),
      max_watch_seconds: Number(sessions.max_watch_seconds || 0),
      likes: Number(video.likes || 0),
      dislikes: Number(video.dislikes || 0),
      favorites: Number(video.favorites_count || 0),
      comments: Number(video.comments_count || 0)
    },
    daily,
    viewRule: {
      countAfterSeconds: thresholdForVideo(Number(video.duration_seconds || 0)),
      dedupeMinutes: VIEW_DEDUPE_MINUTES,
      shortVideoRule: `Если ролик короче ${VIEW_COUNT_AFTER_SECONDS} секунд, просмотр считается после 50% длительности.`
    }
  });
});

// BUG REPORTS
app.post('/api/bug-reports', bugReportLimit, requireAuth, bugScreenshotUpload.single('screenshot'), (req, res) => {
  const screenshot = req.file;
  const cleanup = () => {
    if (screenshot?.path && existsSync(screenshot.path)) rmSync(screenshot.path, { force: true });
  };
  try {
    const user = (req as any).user;
    let parsedClientContext: unknown = req.body.clientContext;
    if (typeof parsedClientContext === 'string' && parsedClientContext.trim()) {
      try { parsedClientContext = JSON.parse(parsedClientContext); }
      catch { parsedClientContext = {}; }
    }
    const data = z.object({
      title: z.string().min(4).max(120),
      description: z.string().min(10).max(6000),
      steps: z.string().max(6000).default(''),
      expected: z.string().max(3000).default(''),
      actual: z.string().max(3000).default(''),
      severity: z.enum(['low', 'normal', 'high', 'critical']).default('normal'),
      pageUrl: z.string().max(500).default(''),
      userAgent: z.string().max(500).default(''),
      consoleLog: z.string().max(8000).default('')
    }).parse(req.body);
    if (screenshot && !looksLikeImage(screenshot.path)) throw new Error('Файл скриншота не похож на JPEG/PNG/WebP');

    const id = uid();
    const createdAt = now();
    const clientContext = normalizeBugClientContext(
      parsedClientContext ?? { userAgent: data.userAgent },
      req.get('user-agent') || ''
    );
    const screenshotUrl = screenshot ? storage.publicUrl('bug-reports',screenshot.filename) : '';
    let transactionOpen = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      transactionOpen = true;
      db.prepare(`
        INSERT INTO bug_reports (
          id,reporter_id,title,description,steps,expected,actual,severity,page_url,user_agent,client_context,
          screenshot_url,console_log,app_version,status,created_at,updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'open',?,?)
      `).run(
        id,
        user.id,
        cleanText(data.title, 120),
        cleanText(data.description, 6000),
        cleanText(data.steps, 6000),
        cleanText(data.expected, 3000),
        cleanText(data.actual, 3000),
        data.severity,
        cleanText(data.pageUrl, 500),
        clientContext.userAgent,
        JSON.stringify(clientContext),
        screenshotUrl,
        cleanText(data.consoleLog, 8000),
        APP_VERSION,
        createdAt,
        createdAt
      );
      addBugEvent({ bugId: id, actorId: user.id, eventType: 'created', toStatus: 'open', message: 'Баг-репорт создан', createdAt });
      notify(user.id, 'bug_report_created', `Баг-репорт «${cleanText(data.title, 120)}» зарегистрирован.`, { targetType: 'bug_report', targetId: id });
      db.exec('COMMIT');
      transactionOpen = false;
    } catch (error) {
      if (transactionOpen) db.exec('ROLLBACK');
      throw error;
    }
    res.status(201).json({ id, status: 'open' });
  } catch (error) {
    cleanup();
    fail(res, error);
  }
});

app.get('/api/me/bug-reports', requireAuth, (req, res) => {
  const user = (req as any).user;
  const bugs = (db.prepare(`
    SELECT id,title,description,steps,expected,actual,severity,page_url,user_agent,client_context,
           screenshot_url,console_log,app_version,fixed_in_version,linked_commit,status,admin_notes,created_at,updated_at
    FROM bug_reports
    WHERE reporter_id=?
    ORDER BY created_at DESC
    LIMIT 50
  `).all(user.id) as any[]).map(row => {
    const bug = hydrateBugReport(row);
    return { ...bug, events: bugEvents(bug.id) };
  });
  res.json({ bugs });
});

app.get('/api/me/bug-reports/:id', requireAuth, (req, res) => {
  const user = (req as any).user;
  const bug = hydrateBugReport(db.prepare(`
    SELECT id,title,description,steps,expected,actual,severity,page_url,user_agent,client_context,
           screenshot_url,console_log,app_version,fixed_in_version,linked_commit,status,admin_notes,created_at,updated_at
    FROM bug_reports
    WHERE id=? AND reporter_id=?
  `).get(routeParam(req, 'id'), user.id));
  if (!bug) return res.status(404).json({ error: 'Баг-репорт не найден' });
  res.json({ bug, events: bugEvents(bug.id) });
});

// REPORTS / MODERATION
app.post('/api/reports', writeLimit, requireAuth, (req, res) => {
  try {
    const user = (req as any).user;
    const data = z.object({ targetType: z.enum(['video', 'comment', 'user']), targetId: z.string().min(1), reason: z.string().min(3).max(1000) }).parse(req.body);
    const duplicate = db.prepare(`SELECT 1 FROM reports WHERE reporter_id=? AND target_type=? AND target_id=? AND status='open'`).get(user.id, data.targetType, data.targetId);
    if (duplicate) return res.status(409).json({ error: 'На этот объект у вас уже есть открытая жалоба' });
    const id = uid();
    db.prepare('INSERT INTO reports (id,reporter_id,target_type,target_id,reason,created_at) VALUES (?,?,?,?,?,?)').run(id, user.id, data.targetType, data.targetId, cleanText(data.reason, 1000), now());
    res.status(201).json({ id });
  } catch (error) { fail(res, error); }
});
app.get('/api/mod/reports', ...requireRole('moderator', 'admin'), (_req, res) => {
  const reports = db.prepare(`SELECT r.*,u.display_name reporter_name FROM reports r JOIN users u ON u.id=r.reporter_id ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END,r.created_at DESC`).all();
  res.json({ reports });
});
app.patch('/api/mod/reports/:id', ...requireRole('moderator', 'admin'), (req, res) => {
  try {
    const actor = (req as any).user;
    const data = z.object({ status: z.enum(['resolved', 'dismissed']), notes: z.string().max(2000).default(''), hideTarget: z.boolean().default(false) }).parse(req.body);
    const report = db.prepare('SELECT * FROM reports WHERE id=?').get(routeParam(req, 'id')) as any;
    if (!report) return res.status(404).json({ error: 'Жалоба не найдена' });
    if (data.hideTarget) {
      if (report.target_type === 'comment') db.prepare('UPDATE comments SET hidden=1 WHERE id=?').run(report.target_id);
      if (report.target_type === 'video') applyVideoModeration(actor, report.target_id, 'restrict', data.notes || report.reason || 'Ограничено по жалобе');
    }
    db.prepare('UPDATE reports SET status=?,notes=?,moderator_id=?,resolved_at=? WHERE id=?').run(data.status, cleanText(data.notes, 2000), actor.id, now(), routeParam(req, 'id'));
    audit(actor.id, `moderation.report.${data.status}`, report.target_type, report.target_id, { reportId: routeParam(req, 'id'), hideTarget: data.hideTarget });
    res.json({ ok: true });
  } catch (error) { fail(res, error); }
});

function applyVideoModeration(actor: any, videoId: string, action: 'restrict' | 'remove' | 'restore', rawReason = '') {
  const video = db.prepare('SELECT * FROM videos WHERE id=?').get(videoId) as any;
  if (!video) throw new Error('Видео не найдено');

  const reason = cleanText(rawReason, 1000);
  const stamp = now();
  const currentState = video.moderation_state || 'active';

  if ((action === 'restrict' || action === 'remove') && reason.length < 3) {
    throw new Error('Укажи причину модерационного действия (минимум 3 символа)');
  }

  if (action === 'restrict') {
    if (currentState === 'removed') throw new Error('Сначала восстанови удалённое видео');
    db.prepare(`
      UPDATE videos SET
        pre_moderation_status = CASE WHEN moderation_state='active' THEN status ELSE pre_moderation_status END,
        pre_moderation_visibility = CASE WHEN moderation_state='active' THEN visibility ELSE pre_moderation_visibility END,
        visibility='restricted', moderation_state='restricted', moderation_reason=?, moderated_by=?, moderated_at=?, updated_at=?
      WHERE id=?
    `).run(reason, actor.id, stamp, stamp, videoId);
  } else if (action === 'remove') {
    db.prepare(`
      UPDATE videos SET
        pre_moderation_status = CASE WHEN moderation_state='active' THEN status ELSE pre_moderation_status END,
        pre_moderation_visibility = CASE WHEN moderation_state='active' THEN visibility ELSE pre_moderation_visibility END,
        status='blocked', visibility='restricted', moderation_state='removed', moderation_reason=?, moderated_by=?, moderated_at=?, updated_at=?
      WHERE id=?
    `).run(reason, actor.id, stamp, stamp, videoId);
    // Do not spend worker time on content removed before transcoding starts.
    db.prepare(`UPDATE processing_jobs SET status='cancelled',stage='cancelled',completed_at=?,error='Остановлено модерацией' WHERE video_id=? AND status='queued'`)
      .run(stamp, videoId);
  } else {
    const restoreStatus = ['draft', 'processing', 'published'].includes(String(video.pre_moderation_status))
      ? String(video.pre_moderation_status)
      : 'published';
    const restoreVisibility = ['public', 'unlisted', 'private'].includes(String(video.pre_moderation_visibility))
      ? String(video.pre_moderation_visibility)
      : 'public';
    db.prepare(`
      UPDATE videos SET
        status=?, visibility=?, moderation_state='active', moderation_reason='', moderated_by=?, moderated_at=?,
        pre_moderation_status='', pre_moderation_visibility='', updated_at=?
      WHERE id=?
    `).run(restoreStatus, restoreVisibility, actor.id, stamp, stamp, videoId);
    if (restoreStatus === 'processing') {
      db.prepare(`UPDATE processing_jobs SET status='queued',stage='queued',progress=0,worker_id=NULL,started_at=NULL,completed_at=NULL,error=NULL WHERE video_id=? AND status='cancelled'`)
        .run(videoId);
    }
  }

  const updated = hydrateVideo(db.prepare(videoSelect + ' WHERE v.id=?').get(videoId));
  audit(actor.id, `moderation.video.${action}`, 'video', videoId, { reason, previousState: currentState });

  if (video.creator_id && video.creator_id !== actor.id) {
    const message = action === 'restrict'
      ? `Доступ к видео «${video.title}» ограничен модерацией. Причина: ${reason}`
      : action === 'remove'
        ? `Видео «${video.title}» удалено с платформы модерацией. Причина: ${reason}`
        : `Видео «${video.title}» восстановлено модерацией.`;
    notify(video.creator_id, `video_moderation_${action}`, message, { actorId: actor.id, targetType: 'video', targetId: videoId });
  }

  return updated;
}

app.get('/api/mod/videos', ...requireRole('moderator', 'admin'), (req, res) => {
  const query = cleanText(String(req.query.q || ''), 120);
  const like = `%${query}%`;
  const where = query
    ? `WHERE v.title LIKE ? OR u.display_name LIKE ? OR u.username LIKE ?`
    : '';
  const statement = db.prepare(`
    ${videoSelect}
    ${where}
    ORDER BY CASE v.moderation_state WHEN 'removed' THEN 0 WHEN 'restricted' THEN 1 ELSE 2 END,
             COALESCE(v.updated_at, v.created_at) DESC
    LIMIT 120
  `);
  const rows = (query ? statement.all(like, like, like) : statement.all()) as any[];
  res.json({ videos: hydrateVideos(rows) });
});

app.patch('/api/mod/videos/:id', ...requireRole('moderator', 'admin'), (req, res) => {
  try {
    const actor = (req as any).user;
    const data = z.object({
      action: z.enum(['restrict', 'remove', 'restore']),
      reason: z.string().max(1000).default('')
    }).parse(req.body);
    const video = applyVideoModeration(actor, routeParam(req, 'id'), data.action, data.reason);
    res.json({ video });
  } catch (error) { fail(res, error); }
});

registerRegionalAdminRoutes(app, { db, requireRole, discoveryConfig, playbackConfig, serviceConfig, phoneRegionService, localNodeId, audit });

// ADMIN
app.get('/api/admin/dashboard', ...requireRole('admin'), (_req, res) => {
  const scalar = (sql: string) => Number((db.prepare(sql).get() as any).c || 0);
  res.json({
    users: scalar('SELECT COUNT(*) c FROM users'),
    videos: scalar('SELECT COUNT(*) c FROM videos'),
    views: scalar('SELECT COALESCE(SUM(views),0) c FROM videos'),
    reports: scalar("SELECT COUNT(*) c FROM reports WHERE status='open'"),
    live: scalar("SELECT COUNT(*) c FROM streams WHERE status='live'"),
    queued: scalar("SELECT COUNT(*) c FROM processing_jobs WHERE status='queued'"),
    processing: scalar("SELECT COUNT(*) c FROM processing_jobs WHERE status='processing'"),
    failed: scalar("SELECT COUNT(*) c FROM processing_jobs WHERE status='failed'"),
    bugs: scalar("SELECT COUNT(*) c FROM bug_reports WHERE status IN ('open','triaged','in_progress')")
  });
});
app.get('/api/admin/users', ...requireRole('admin'), (_req, res) => res.json({ users: db.prepare(`SELECT id,email,username,display_name,avatar_url,role,suspended_until,banned_at,created_at FROM users ORDER BY created_at DESC`).all() }));
app.patch('/api/admin/users/:id/role', ...requireRole('admin'), (req, res) => {
  try {
    const actor = (req as any).user;
    const { role } = z.object({ role: z.enum(['user', 'moderator', 'admin']) }).parse(req.body);
    if (actor.id === routeParam(req, 'id') && role !== 'admin') return res.status(400).json({ error: 'Нельзя снять admin с самого себя через UI' });
    db.prepare('UPDATE users SET role=? WHERE id=?').run(role, routeParam(req, 'id'));
    audit(actor.id, 'admin.role.change', 'user', routeParam(req, 'id'), { role });
    res.json({ ok: true });
  } catch (error) { fail(res, error); }
});
app.patch('/api/admin/users/:id/ban', ...requireRole('admin'), (req, res) => {
  const actor = (req as any).user;
  if (actor.id === routeParam(req, 'id')) return res.status(400).json({ error: 'Самобан — эффектно, но запрещено' });
  const row = db.prepare('SELECT banned_at FROM users WHERE id=?').get(routeParam(req, 'id')) as any;
  const banned = !row?.banned_at;
  db.prepare('UPDATE users SET banned_at=? WHERE id=?').run(banned ? now() : null, routeParam(req, 'id'));
  audit(actor.id, banned ? 'admin.ban' : 'admin.unban', 'user', routeParam(req, 'id'));
  res.json({ banned });
});
app.get('/api/admin/audit', ...requireRole('admin'), (_req, res) => res.json({ logs: db.prepare(`SELECT a.*,u.display_name actor_name FROM audit_logs a JOIN users u ON u.id=a.actor_id ORDER BY a.created_at DESC LIMIT 200`).all() }));
app.get('/api/admin/bugs', ...requireRole('admin'), (_req, res) => {
  const bugs = (db.prepare(`
    SELECT b.*,u.display_name reporter_name,u.username reporter_username,u.email reporter_email
    FROM bug_reports b
    JOIN users u ON u.id=b.reporter_id
    ORDER BY
      CASE b.status WHEN 'open' THEN 0 WHEN 'triaged' THEN 1 WHEN 'in_progress' THEN 2 ELSE 3 END,
      CASE b.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
      b.created_at DESC
    LIMIT 200
  `).all() as any[]).map(hydrateBugReport);
  res.json({ bugs });
});

app.get('/api/admin/bugs/:id', ...requireRole('admin'), (req, res) => {
  const bug = hydrateBugReport(db.prepare(`
    SELECT b.*,u.display_name reporter_name,u.username reporter_username,u.email reporter_email
    FROM bug_reports b
    JOIN users u ON u.id=b.reporter_id
    WHERE b.id=?
  `).get(routeParam(req, 'id')));
  if (!bug) return res.status(404).json({ error: 'Баг-репорт не найден' });
  res.json({ bug, events: bugEvents(bug.id) });
});
app.patch('/api/admin/bugs/:id', ...requireRole('admin'), (req, res) => {
  try {
    const actor = (req as any).user;
    const data = z.object({
      status: z.enum(['open', 'triaged', 'in_progress', 'resolved', 'closed']),
      notes: z.string().max(4000).default(''),
      fixedInVersion: z.string().max(32).default(''),
      linkedCommit: z.string().max(80).default('')
    }).parse(req.body);
    const bug = db.prepare('SELECT * FROM bug_reports WHERE id=?').get(routeParam(req, 'id')) as any;
    if (!bug) return res.status(404).json({ error: 'Баг-репорт не найден' });
    const stamp = now();
    const notes = cleanText(data.notes, 4000);
    const fixedInVersion = cleanText(data.fixedInVersion, 32);
    const linkedCommit = cleanText(data.linkedCommit, 80);
    db.prepare('UPDATE bug_reports SET status=?,admin_notes=?,fixed_in_version=?,linked_commit=?,updated_at=? WHERE id=?')
      .run(data.status, notes, fixedInVersion, linkedCommit, stamp, bug.id);

    const changes: string[] = [];
    if (bug.status !== data.status) changes.push(`Статус: ${bug.status} → ${data.status}`);
    if ((bug.admin_notes || '') !== notes && notes) changes.push(notes);
    if ((bug.fixed_in_version || '') !== fixedInVersion && fixedInVersion) changes.push(`Исправлено в версии ${fixedInVersion}`);
    if ((bug.linked_commit || '') !== linkedCommit && linkedCommit) changes.push(`Commit: ${linkedCommit}`);
    addBugEvent({
      bugId: bug.id,
      actorId: actor.id,
      eventType: 'admin_update',
      fromStatus: bug.status,
      toStatus: data.status,
      message: changes.join(' · ') || 'Данные баг-репорта обновлены',
      createdAt: stamp
    });
    audit(actor.id, 'admin.bug.update', 'bug_report', bug.id, { status: data.status, fixedInVersion, linkedCommit });
    if (bug.reporter_id) {
      const suffix = fixedInVersion ? ` Исправление отмечено для версии ${fixedInVersion}.` : '';
      notify(bug.reporter_id, 'bug_report_updated', `Статус баг-репорта «${bug.title}» изменён на ${data.status}.${suffix}`, { actorId: actor.id, targetType: 'bug_report', targetId: bug.id });
    }
    res.json({ ok: true });
  } catch (error) { fail(res, error); }
});
app.get('/api/admin/processing', ...requireRole('admin'), (_req, res) => {
  const jobs = db.prepare(`SELECT pj.*,v.title,u.display_name creator_name FROM processing_jobs pj JOIN videos v ON v.id=pj.video_id JOIN users u ON u.id=pj.creator_id ORDER BY CASE pj.status WHEN 'processing' THEN 0 WHEN 'queued' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END,pj.queued_at DESC LIMIT 200`).all();
  res.json({ jobs });
});
app.post('/api/admin/processing/:id/retry', ...requireRole('admin'), (req, res) => {
  const actor = (req as any).user;
  const job = db.prepare('SELECT * FROM processing_jobs WHERE id=?').get(routeParam(req, 'id')) as any;
  if (!job) return res.status(404).json({ error: 'Задание не найдено' });
  const stamp = now();
  db.prepare(`UPDATE processing_jobs SET status='queued',stage='queued',progress=0,error=NULL,technical_error='',encoder_name='',encoder_kind='',fallback_used=0,cancel_requested=0,worker_id=NULL,started_at=NULL,completed_at=NULL,queued_at=? WHERE id=?`).run(stamp, job.id);
  db.prepare(`UPDATE videos SET status='processing',processing_stage='queued',processing_progress=0,processing_error=NULL,updated_at=? WHERE id=?`).run(stamp, job.video_id);
  db.prepare(`INSERT INTO processing_job_events (id,job_id,video_id,event_type,stage,progress,message,created_at) VALUES (?,?,?,?,?,?,?,?)`).run(uid(), job.id, job.video_id, 'retry', 'queued', 0, `Admin ${actor.username} повторил задачу`, stamp);
  audit(actor.id, 'admin.processing.retry', 'video', job.video_id, { jobId: job.id });
  res.json({ ok: true });
});

app.post('/api/admin/processing/:id/cancel', ...requireRole('admin'), (req, res) => {
  const actor = (req as any).user;
  const job = db.prepare('SELECT * FROM processing_jobs WHERE id=?').get(routeParam(req, 'id')) as any;
  if (!job) return res.status(404).json({ error: 'Задание не найдено' });
  if (!['queued', 'processing'].includes(String(job.status))) return res.status(409).json({ error: 'Это задание уже нельзя отменить' });
  if (job.status === 'queued') {
    const stamp = now();
    db.prepare(`UPDATE processing_jobs SET status='cancelled',stage='cancelled',cancel_requested=0,completed_at=?,worker_id=NULL WHERE id=?`).run(stamp, job.id);
    const moderated = db.prepare('SELECT moderation_state FROM videos WHERE id=?').get(job.video_id) as any;
    const finalStatus = String(moderated?.moderation_state || 'active') === 'removed' ? 'blocked' : 'published';
    db.prepare(`UPDATE videos SET video_url=original_video_url,status=?,processing_stage='cancelled',processing_error=NULL,updated_at=? WHERE id=?`).run(finalStatus, stamp, job.video_id);
    db.prepare(`INSERT INTO processing_job_events (id,job_id,video_id,event_type,stage,progress,message,created_at) VALUES (?,?,?,?,?,?,?,?)`).run(uid(), job.id, job.video_id, 'cancelled', 'cancelled', Number(job.progress || 0), `Отменено администратором @${actor.username}`, stamp);
  } else {
    requestTranscodeCancel(job.id);
  }
  audit(actor.id, 'admin.processing.cancel', 'video', job.video_id, { jobId: job.id });
  res.json({ ok: true });
});

app.get('/api/admin/categories', ...requireRole('admin'), (_req, res) => res.json({ categories: db.prepare('SELECT * FROM categories ORDER BY sort_order,name').all() }));
app.post('/api/admin/categories', ...requireRole('admin'), (req, res) => {
  try {
    const actor = (req as any).user;
    const data = z.object({ name: z.string().min(2).max(40), description: z.string().max(300).default('') }).parse(req.body);
    const name = cleanText(data.name, 40); const id = uid();
    const order = Number((db.prepare('SELECT COALESCE(MAX(sort_order),0)+1 n FROM categories').get() as any).n || 0);
    db.prepare('INSERT INTO categories (id,slug,name,description,active,sort_order,created_at) VALUES (?,?,?,?,1,?,?)').run(id, slugify(name), name, cleanText(data.description, 300), order, now());
    audit(actor.id, 'admin.category.create', 'category', id, { name });
    res.status(201).json({ category: db.prepare('SELECT * FROM categories WHERE id=?').get(id) });
  } catch (error) { fail(res, error); }
});
app.patch('/api/admin/categories/:id', ...requireRole('admin'), (req, res) => {
  try {
    const actor = (req as any).user;
    const data = z.object({ name: z.string().min(2).max(40), description: z.string().max(300).default(''), active: z.boolean() }).parse(req.body);
    const old = db.prepare('SELECT * FROM categories WHERE id=?').get(routeParam(req, 'id')) as any;
    if (!old) return res.status(404).json({ error: 'Категория не найдена' });
    const name = cleanText(data.name, 40);
    db.prepare('UPDATE categories SET name=?,slug=?,description=?,active=? WHERE id=?').run(name, slugify(name), cleanText(data.description, 300), data.active ? 1 : 0, routeParam(req, 'id'));
    if (old.name !== name) db.prepare('UPDATE videos SET category=? WHERE category=?').run(name, old.name);
    audit(actor.id, 'admin.category.update', 'category', routeParam(req, 'id'), { oldName: old.name, name, active: data.active });
    res.json({ ok: true });
  } catch (error) { fail(res, error); }
});

registerSquadsRoutes(app, { db });

// SPA production
const dist = resolve('./dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/.*/, (_req, res) => res.sendFile(resolve(dist, 'index.html')));
}

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  const aborted = err?.type === 'request.aborted' || err?.code === 'ECONNRESET' || err?.message === 'Request aborted';
  if (aborted) {
    console.warn('[upload] Клиент оборвал HTTP-запрос; сервер продолжает работу, chunk uploader сможет повторить только потерянную часть.');
    if (!res.headersSent) return res.status(499).json({ error: 'Запрос был прерван клиентом' });
    return;
  }

  console.error(err);
  if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Файл превышает допустимый размер для этого поля.' });
  res.status(500).json({ error: err?.message || 'Внутренняя ошибка сервера' });
});

app.listen(port, '127.0.0.1', () => {
  console.log(`NekoStream API: http://127.0.0.1:${port}`);
  void startTranscodeWorkers()
    .then(info => console.log(`Transcoder ready: ${info.encoder.label}; workers=${info.workers}`))
    .catch(error => console.error('[transcoder] Не удалось запустить workers:', error));
});
