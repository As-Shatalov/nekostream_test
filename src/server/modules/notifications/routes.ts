import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { z } from 'zod';

export function registerNotificationsRoutes(app:Express,deps:Pick<RouteDependencies,'db'|'requireAuth'|'writeLimit'|'now'>) {
const {db,requireAuth,writeLimit,now}=deps;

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

}
