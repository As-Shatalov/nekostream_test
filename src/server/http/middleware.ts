import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RouteDependencies } from './route-dependencies.ts';
import type { PublicStorageArea } from '../storage.ts';
import { createRegionalServiceGuard, REGIONAL_SERVICE_MOUNTS } from '../region-service.ts';
import { createVideoMediaGuard } from '../video-playback-access.ts';

export function registerBaseMiddleware(app:Express,{db,serviceConfig,optionalUser}:Pick<RouteDependencies,'db'|'serviceConfig'|'optionalUser'>) {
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
}

export function registerMediaMiddleware(app:Express,{db,storage,playbackConfig,optionalUser}:Pick<RouteDependencies,'db'|'storage'|'playbackConfig'|'optionalUser'>) {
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
}

export function registerSpaAndErrorMiddleware(app:Express) {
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
}
