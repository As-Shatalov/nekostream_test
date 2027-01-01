import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { routeParam, fail, cleanText } from '../../http/helpers.ts';
import { z } from 'zod';
import { QueueError } from '../processing/repository.ts';
import { existsSync, rmSync, statSync } from 'node:fs';
import { videoSelect } from '../../http/video-query.ts';
import { parseTags, createStudioHelpers } from '../studio/shared.ts';

export function registerStudioRoutes(app:Express,deps:Pick<RouteDependencies,'db'|'requireAuth'|'writeLimit'|'uploadLimit'|'storage'|'now'|'uid'|'notify'|'hydrateVideo'|'setVideoTags'|'createVideoThumbnailCandidate'|'getTranscoderRuntimeInfo'|'processingService'|'analyticsService'>) {
const {db,requireAuth,writeLimit,uploadLimit,storage,now,uid,notify,hydrateVideo,setVideoTags,createVideoThumbnailCandidate,getTranscoderRuntimeInfo,processingService,analyticsService}=deps;
const {assertCategory}=createStudioHelpers({db});
const studioJob=processingService.detail;

app.get('/api/studio/videos', requireAuth, (req, res) => {
  const rows = db.prepare(`${videoSelect}
    LEFT JOIN processing_jobs pj ON pj.video_id=v.id
    WHERE v.creator_id=? ORDER BY v.created_at DESC`).all((req as any).user.id) as any[];
  const videos = rows.map(video => {
    const job = studioJob(video.id);
    const queuePosition = processingService.position(video.id);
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

app.post('/api/studio/processing/:id/cancel',writeLimit,requireAuth,(req,res)=>{
  try{
    const result=processingService.cancel(routeParam(req,'id'),(req as any).user);
    res.status(result.status==='cancelling'?202:200).json(result);
  }catch(error){fail(res,error,error instanceof QueueError?error.status:400);}
});

app.post('/api/studio/videos/:id/reprocess',uploadLimit,writeLimit,requireAuth,(req,res)=>{
  try{res.status(202).json(processingService.reprocess(routeParam(req,'id'),(req as any).user));}
  catch(error){fail(res,error,error instanceof QueueError?error.status:400);}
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
  const queuePosition = processingService.position(video.id);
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

app.get('/api/studio/analytics',requireAuth,(req,res)=>{
  res.set('Cache-Control','private, no-store');
  res.json(analyticsService.channel((req as any).user.id));
});

app.get('/api/studio/videos/:id/analytics',requireAuth,(req,res)=>{
  res.set('Cache-Control','private, no-store');
  const result=analyticsService.read(routeParam(req,'id'),(req as any).user.id);
  if(!result)return res.status(404).json({error:'Видео не найдено или принадлежит другому автору'});
  res.json(result);
});

}
