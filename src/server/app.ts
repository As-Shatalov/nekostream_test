import express, { type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { existsSync, readFileSync } from 'node:fs';
import { getLocalStorage, type PublicStorageArea } from './storage.ts';
import { resolve } from 'node:path';
import { isIP } from 'node:net';
import { db, getVideoTags, notify, now, publicUser, setVideoTags, slugify, uid } from './db.ts';
import { optionalUser, requireAuth, requireRole, setAuthCookie, signUser } from './auth.ts';
import { createVideoThumbnailCandidate, getTranscoderRuntimeInfo, requestTranscodeCancel } from './transcoder.ts';
import { validNodeId } from './region-node-registry.ts';
import { readDiscoveryConfig, discoveryVideoPredicate } from './region-router.ts';
import { readPlaybackConfig, createVideoMediaGuard } from './video-playback-access.ts';
import { readServiceConfig, createRegionalServiceGuard, REGIONAL_SERVICE_MOUNTS } from './region-service.ts';
import { createPhoneRegionService } from './phone-identity.ts';
import { createTwilioPhoneProvider } from './phone-provider.ts';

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

import { registerMetaRoutes } from './modules/meta/routes.ts';
import { registerLibraryRoutes } from './modules/library/routes.ts';
import { registerProfileRoutes } from './modules/profile/routes.ts';
import { registerNotificationsRoutes } from './modules/notifications/routes.ts';
import { registerUploadsRoutes } from './modules/uploads/routes.ts';
import { registerStudioRoutes } from './modules/studio/routes.ts';
import { registerBugsRoutes } from './modules/bugs/routes.ts';
import { registerModerationRoutes } from './modules/moderation/routes.ts';
import { registerAdminRoutes } from './modules/admin/routes.ts';

/** Compose the HTTP application without listening or starting background workers. */
export function createApp() {
const discoveryConfig = readDiscoveryConfig({REGION_DISCOVERY_FILTER: process.env.REGION_DISCOVERY_FILTER, REGION_INSTANCE_CODE: process.env.REGION_INSTANCE_CODE});
const discoveryPredicate = discoveryVideoPredicate(discoveryConfig);
const localNodeId = process.env.REGION_NODE_ID || '';
if (localNodeId && !validNodeId(localNodeId)) throw new Error('Invalid REGION_NODE_ID');
const playbackConfig = readPlaybackConfig(discoveryConfig, process.env.REGION_PLAYBACK_ENFORCEMENT);
const serviceConfig = readServiceConfig(discoveryConfig.region, process.env.REGION_SERVICE_ENFORCEMENT);
const app = express();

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


registerMetaRoutes(app, { db,serviceConfig,appVersion:APP_VERSION });

registerAuthRoutes(app, { db, now, uid, publicUser, optionalUser, signUser, setAuthCookie, authLimit });

registerIdentityRoutes(app, { db, phoneRegionService, requireAuth, phoneSmsLimit, writeLimit });

registerVideosRoutes(app, { db, optionalUser, discoveryConfig, discoveryPredicate, playbackConfig, hydrateVideo, hydrateVideos });

registerViewsRoutes(app, { db, optionalUser, now, uid, writeLimit });

registerSocialRoutes(app, { db, requireAuth, writeLimit, now, notify });

registerCommentsRoutes(app, { db, optionalUser, requireAuth, writeLimit, now, uid, notify });

registerLibraryRoutes(app, { db,requireAuth,hydrateVideos });

registerProfileRoutes(app, { db,requireAuth,uploadLimit,writeLimit,storage,uid,publicUser });

registerNotificationsRoutes(app, { db,requireAuth,writeLimit,now });

registerPlaylistsRoutes(app, { db, optionalUser, requireAuth, writeLimit, now, uid, hydrateVideos, discoveryPredicate });

registerStreamsRoutes(app, { db, requireAuth, writeLimit, now, uid });

const {startCleanup: startUploadCleanup} = registerUploadsRoutes(app, { db,requireAuth,writeLimit,uploadLimit,uploadChunkLimit,storage,now,uid,notify,setVideoTags });

registerStudioRoutes(app, { db,requireAuth,writeLimit,uploadLimit,storage,now,uid,notify,hydrateVideo,setVideoTags,createVideoThumbnailCandidate,getTranscoderRuntimeInfo,requestTranscodeCancel });

registerBugsRoutes(app, { db,requireAuth,bugReportLimit,storage,now,uid,notify,appVersion:APP_VERSION });

registerModerationRoutes(app, { db,requireAuth,requireRole,writeLimit,now,uid,audit,notify,hydrateVideo,hydrateVideos });

registerRegionalAdminRoutes(app, { db, requireRole, discoveryConfig, playbackConfig, serviceConfig, phoneRegionService, localNodeId, audit });

registerAdminRoutes(app, { db,requireRole,now,uid,audit,notify,slugify,requestTranscodeCancel });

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

return {app,startUploadCleanup};
}