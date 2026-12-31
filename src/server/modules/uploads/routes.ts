import express, { type Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { routeParam, fail, cleanText } from '../../http/helpers.ts';
import { z } from 'zod';
import { existsSync, rmSync, statSync } from 'node:fs';
import { parseTags, createStudioHelpers } from '../studio/shared.ts';
import type { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { extname } from 'node:path';
import { looksLikeImage, looksLikeVideo } from '../../file-signatures.ts';
import { withUploadSessionLock } from '../../upload-session-lock.ts';
import { ChunkUploadError } from '../../upload-chunks.ts';
import { MAX_VIDEO_UPLOAD_BYTES, UPLOAD_CHUNK_BYTES, safeUploadExtension, safeVideoExtensionFromMetadata } from './config.ts';

import {createUploadSessionRepository} from './session-repository.ts';
import {createUploadSessionService} from './session-service.ts';
import {UploadSessionError} from './session-types.ts';
import {uploadCreateSchema,uploadMetadataSchema} from './session-validation.ts';

export function registerUploadsRoutes(app:Express,deps:Pick<RouteDependencies,'db'|'requireAuth'|'writeLimit'|'uploadLimit'|'uploadChunkLimit'|'storage'|'now'|'uid'|'notify'|'setVideoTags'>) {
const {db,requireAuth,writeLimit,uploadLimit,uploadChunkLimit,storage,now,uid,notify,setVideoTags}=deps;
const uploadsDir=storage.directory('uploads');
const {assertCategory,queueQuota}=createStudioHelpers({db});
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

const sessions=createUploadSessionService({sessions:createUploadSessionRepository(db),storage,now,uid,assertCategory});
const uploadSessionRow=sessions.readLocked;
function uploadSessionOwner(req:Request,res:Response,next:NextFunction){
  if(!sessions.owns(routeParam(req,'id'),(req as any).user.id))return res.status(404).json({error:'Сессия загрузки не найдена'});
  next();
}
function sessionFailure(res:Response,error:unknown){
  if(error instanceof UploadSessionError)return fail(res,error,error.status);
  if(error instanceof z.ZodError)return fail(res,error);
  console.error('[upload] Ошибка сессии:',error);
  return res.status(500).json({error:'Ошибка сохранения сессии загрузки'});
}
app.post('/api/studio/upload-sessions',uploadLimit,writeLimit,requireAuth,async(req,res)=>{
  try{res.status(201).json(await sessions.create((req as any).user.id,uploadCreateSchema.parse(req.body)));}
  catch(error){sessionFailure(res,error);}
});
app.get('/api/studio/upload-sessions/:id',requireAuth,uploadSessionOwner,async(req,res)=>{
  try{res.set('Cache-Control','private, no-store').json(await sessions.get(routeParam(req,'id'),(req as any).user.id));}
  catch(error){sessionFailure(res,error);}
});
app.patch('/api/studio/upload-sessions/:id',writeLimit,requireAuth,uploadSessionOwner,async(req,res)=>{
  try{res.json(await sessions.update(routeParam(req,'id'),(req as any).user.id,uploadMetadataSchema.parse(req.body)));}
  catch(error){sessionFailure(res,error);}
});
app.post('/api/studio/upload-sessions/:id/thumbnail',writeLimit,requireAuth,uploadSessionOwner,uploadThumbnail.single('thumbnail'),async(req,res)=>{
  try{res.json(await sessions.thumbnail(routeParam(req,'id'),(req as any).user.id,req.file));}
  catch(error){sessionFailure(res,error);}
});
app.put('/api/studio/upload-sessions/:id/chunk',uploadChunkLimit,requireAuth,uploadSessionOwner,express.raw({type:'application/octet-stream',limit:UPLOAD_CHUNK_BYTES+1024}),async(req,res)=>{
  try{
    res.json(await sessions.chunk(routeParam(req,'id'),(req as any).user.id,Number(req.get('x-upload-offset')),Buffer.isBuffer(req.body)?req.body:Buffer.alloc(0)));
  }catch(error){
    if(error instanceof ChunkUploadError)return res.status(error.status).json({error:error.message,...(error.expectedOffset===undefined?{}:{expectedOffset:error.expectedOffset})});
    console.error('[upload] Ошибка записи чанка:',error);
    return res.status(500).json({error:'Ошибка сохранения блока. Повтори загрузку — прогресс восстановится с диска.'});
  }
});
app.delete('/api/studio/upload-sessions/:id',writeLimit,requireAuth,uploadSessionOwner,async(req,res)=>{
  try{res.json(await sessions.cancel(routeParam(req,'id'),(req as any).user.id));}
  catch(error){sessionFailure(res,error);}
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
return {startCleanup:sessions.startCleanup};
}
