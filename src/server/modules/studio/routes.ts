import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { routeParam, fail, cleanText } from '../../http/helpers.ts';
import { z } from 'zod';
import { existsSync, rmSync, statSync } from 'node:fs';
import { videoSelect } from '../../http/video-query.ts';
import { parseTags, createStudioHelpers } from '../studio/shared.ts';
import { VIEW_COUNT_AFTER_SECONDS, VIEW_DEDUPE_MINUTES, thresholdForVideo } from '../views/metrics.ts';

export function registerStudioRoutes(app:Express,deps:Pick<RouteDependencies,'db'|'requireAuth'|'writeLimit'|'uploadLimit'|'storage'|'now'|'uid'|'notify'|'hydrateVideo'|'setVideoTags'|'createVideoThumbnailCandidate'|'getTranscoderRuntimeInfo'|'requestTranscodeCancel'>) {
const {db,requireAuth,writeLimit,uploadLimit,storage,now,uid,notify,hydrateVideo,setVideoTags,createVideoThumbnailCandidate,getTranscoderRuntimeInfo,requestTranscodeCancel}=deps;
const {assertCategory,queueQuota}=createStudioHelpers({db});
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

}
