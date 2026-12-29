import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { z } from 'zod';
import { routeParam, fail } from '../../http/helpers.ts';
import { buildViewerKey, thresholdForVideo, VIEW_DEDUPE_MINUTES } from './metrics.ts';

export function registerViewsRoutes(app: Express, deps: Pick<RouteDependencies, 'db' | 'optionalUser' | 'now' | 'uid' | 'writeLimit'>) {
  const { db, optionalUser, now, uid, writeLimit } = deps;
app.post('/api/videos/:id/view', writeLimit, async (req, res) => {
  try {
    const data = z.object({
      sessionId: z.string().min(8).max(100),
      watchSeconds: z.number().min(0).max(86_400),
      currentTime: z.number().min(0).max(86_400).optional(),
      completion: z.number().min(0).max(1)
    }).parse(req.body);

    const video = db.prepare('SELECT id,creator_id,duration_seconds,views FROM videos WHERE id=?').get(routeParam(req, 'id')) as any;
    if (!video) return res.status(404).json({ error: 'Видео не найдено' });

    const user = await optionalUser(req);
    const viewerKey = buildViewerKey(req, user);
    const stamp = now();
    const watchSeconds = Math.floor(data.watchSeconds);
    const currentTime = Math.max(0, data.currentTime ?? data.watchSeconds);
    const threshold = thresholdForVideo(Number(video.duration_seconds || 0));

    let row = db.prepare(`
      SELECT id,watch_seconds,counted
      FROM video_views
      WHERE video_id=? AND session_id=?
      LIMIT 1
    `).get(routeParam(req, 'id'), data.sessionId) as any;

    if (!row) {
      const id = uid();
      db.prepare(`
        INSERT INTO video_views (
          id,video_id,user_id,session_id,viewer_key,watch_seconds,current_position,
          completion,counted,counted_at,last_seen_at,created_at
        ) VALUES (?,?,?,?,?,?,?,?,0,NULL,?,?)
      `).run(
        id,
        routeParam(req, 'id'),
        user?.id || null,
        data.sessionId,
        viewerKey,
        watchSeconds,
        currentTime,
        data.completion,
        stamp,
        stamp
      );
      row = { id, watch_seconds: watchSeconds, counted: 0 };
    } else {
      db.prepare(`
        UPDATE video_views
        SET
          user_id=COALESCE(user_id,?),
          viewer_key=?,
          watch_seconds=MAX(watch_seconds,?),
          current_position=?,
          completion=MAX(completion,?),
          last_seen_at=?
        WHERE id=?
      `).run(
        user?.id || null,
        viewerKey,
        watchSeconds,
        currentTime,
        data.completion,
        stamp,
        row.id
      );
      row.watch_seconds = Math.max(Number(row.watch_seconds || 0), watchSeconds);
    }

    let countedView = false;
    if (!row.counted && Number(row.watch_seconds) >= threshold) {
      const cutoff = new Date(Date.now() - VIEW_DEDUPE_MINUTES * 60_000).toISOString();
      const recentCredit = db.prepare(`
        SELECT id
        FROM video_views
        WHERE
          video_id=?
          AND viewer_key=?
          AND counted=1
          AND counted_at>=?
          AND id<>?
        LIMIT 1
      `).get(routeParam(req, 'id'), viewerKey, cutoff, row.id);

      if (!recentCredit) {
        db.prepare('UPDATE video_views SET counted=1,counted_at=? WHERE id=?').run(stamp, row.id);
        db.prepare('UPDATE videos SET views=views+1 WHERE id=?').run(routeParam(req, 'id'));
        countedView = true;
      }
    }

    if (user) {
      db.prepare(`
        INSERT INTO history (user_id,video_id,progress_seconds,last_watched_at)
        VALUES (?,?,?,?)
        ON CONFLICT(user_id,video_id)
        DO UPDATE SET
          progress_seconds=excluded.progress_seconds,
          last_watched_at=excluded.last_watched_at
      `).run(user.id, routeParam(req, 'id'), Math.floor(currentTime), stamp);
    }

    const publicViews = Number((db.prepare('SELECT views FROM videos WHERE id=?').get(routeParam(req, 'id')) as any)?.views || 0);
    res.json({
      ok: true,
      countedView,
      publicViews,
      watchSeconds: Number(row.watch_seconds),
      viewThresholdSeconds: threshold,
      dedupeMinutes: VIEW_DEDUPE_MINUTES
    });
  } catch (error) { fail(res, error); }
});
}
