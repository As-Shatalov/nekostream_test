import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { routeParam, fail, cleanText } from '../../http/helpers.ts';
import { z } from 'zod';
import { existsSync, rmSync, statSync } from 'node:fs';
import multer from 'multer';
import { storageKeyFromUrl } from '../../storage.ts';
import { looksLikeImageBuffer } from '../../file-signatures.ts';

export function registerProfileRoutes(app:Express,deps:Pick<RouteDependencies,'db'|'requireAuth'|'uploadLimit'|'writeLimit'|'storage'|'uid'|'publicUser'>) {
const {db,requireAuth,uploadLimit,writeLimit,storage,uid,publicUser}=deps;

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

}
