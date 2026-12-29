import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { z } from 'zod';
import { routeParam, fail, cleanText } from '../../http/helpers.ts';

export function registerStreamsRoutes(app: Express, deps: Pick<RouteDependencies, 'db' | 'requireAuth' | 'writeLimit' | 'now' | 'uid'>) {
  const { db, requireAuth, writeLimit, now, uid } = deps;
// STREAMS
app.get('/api/streams', (_req, res) => {
  const rows = db.prepare(`SELECT s.*,u.username,u.display_name creator_name,u.avatar_url creator_avatar FROM streams s JOIN users u ON u.id=s.creator_id ORDER BY CASE s.status WHEN 'live' THEN 0 WHEN 'upcoming' THEN 1 ELSE 2 END,s.viewer_count DESC`).all();
  res.json({ streams: rows });
});
app.get('/api/streams/:id', (req, res) => {
  const stream = db.prepare(`SELECT s.*,u.username,u.display_name creator_name,u.avatar_url creator_avatar FROM streams s JOIN users u ON u.id=s.creator_id WHERE s.id=?`).get(routeParam(req, 'id'));
  if (!stream) return res.status(404).json({ error: 'Стрим не найден' });
  const chat = db.prepare(`SELECT m.*,u.display_name,u.avatar_url FROM stream_chat_messages m JOIN users u ON u.id=m.user_id WHERE stream_id=? ORDER BY created_at DESC LIMIT 100`).all(routeParam(req, 'id')).reverse();
  res.json({ stream, chat });
});
app.post('/api/streams/:id/chat', writeLimit, requireAuth, (req, res) => {
  try {
    const user = (req as any).user;
    const { body } = z.object({ body: z.string().trim().min(1).max(500) }).parse(req.body);
    const id = uid(); const created = now();
    db.prepare('INSERT INTO stream_chat_messages (id,stream_id,user_id,body,created_at) VALUES (?,?,?,?,?)').run(id, routeParam(req, 'id'), user.id, cleanText(body, 500), created);
    res.status(201).json({ id, body: cleanText(body, 500), display_name: user.display_name, avatar_url: user.avatar_url, created_at: created });
  } catch (error) { fail(res, error); }
});
}
