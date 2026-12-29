import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { routeParam, fail, cleanText } from '../../http/helpers.ts';
import { z } from 'zod';
import { videoSelect } from '../../http/video-query.ts';

export function registerModerationRoutes(app:Express,deps:Pick<RouteDependencies,'db'|'requireAuth'|'requireRole'|'writeLimit'|'now'|'uid'|'audit'|'notify'|'hydrateVideo'|'hydrateVideos'>) {
const {db,requireAuth,requireRole,writeLimit,now,uid,audit,notify,hydrateVideo,hydrateVideos}=deps;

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

}
