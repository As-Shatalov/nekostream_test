import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { z } from 'zod';
import { routeParam, fail } from '../../http/helpers.ts';

export function registerSocialRoutes(app: Express, deps: Pick<RouteDependencies, 'db' | 'requireAuth' | 'writeLimit' | 'now' | 'notify'>) {
  const { db, requireAuth, writeLimit, now, notify } = deps;
// REACTIONS / SOCIAL
app.post('/api/videos/:id/reaction', writeLimit, requireAuth, (req, res) => {
  try {
    const user = (req as any).user;
    const videoId = routeParam(req, 'id');
    const { reaction } = z.object({ reaction: z.enum(['like', 'dislike', 'none']) }).parse(req.body);
    const old = db.prepare('SELECT reaction FROM video_reactions WHERE user_id=? AND video_id=?').get(user.id, videoId) as any;
    if (old) {
      const column = old.reaction === 'like' ? 'likes' : 'dislikes';
      db.prepare(`UPDATE videos SET ${column}=MAX(0,${column}-1) WHERE id=?`).run(videoId);
    }
    db.prepare('DELETE FROM video_reactions WHERE user_id=? AND video_id=?').run(user.id, videoId);
    if (reaction !== 'none') {
      db.prepare('INSERT INTO video_reactions (user_id,video_id,reaction,created_at) VALUES (?,?,?,?)').run(user.id, videoId, reaction, now());
      const column = reaction === 'like' ? 'likes' : 'dislikes';
      db.prepare(`UPDATE videos SET ${column}=${column}+1 WHERE id=?`).run(videoId);
    }
    const counts = db.prepare('SELECT likes,dislikes FROM videos WHERE id=?').get(videoId) as any;
    res.json({ reaction, liked: reaction === 'like', disliked: reaction === 'dislike', likes: Number(counts?.likes || 0), dislikes: Number(counts?.dislikes || 0) });
  } catch (error) { fail(res, error); }
});

for (const [path, table, counter] of [['favorite', 'favorites', 'favorites_count'], ['watch-later', 'watch_later', null]] as const) {
  app.post(`/api/videos/:id/${path}`, writeLimit, requireAuth, (req, res) => {
    const user = (req as any).user;
    const videoId = routeParam(req, 'id');
    const old = db.prepare(`SELECT 1 FROM ${table} WHERE user_id=? AND video_id=?`).get(user.id, videoId);
    if (old) {
      db.prepare(`DELETE FROM ${table} WHERE user_id=? AND video_id=?`).run(user.id, videoId);
      if (counter) db.prepare(`UPDATE videos SET ${counter}=MAX(0,${counter}-1) WHERE id=?`).run(videoId);
    } else {
      db.prepare(`INSERT INTO ${table} (user_id,video_id,created_at) VALUES (?,?,?)`).run(user.id, videoId, now());
      if (counter) db.prepare(`UPDATE videos SET ${counter}=${counter}+1 WHERE id=?`).run(videoId);
    }
    const counts = db.prepare('SELECT favorites_count FROM videos WHERE id=?').get(videoId) as any;
    res.json({ active: !old, favoritesCount: Number(counts?.favorites_count || 0) });
  });
}

app.post('/api/creators/:id/follow', writeLimit, requireAuth, (req, res) => {
  const user = (req as any).user;
  const creatorId = routeParam(req, 'id');
  if (user.id === creatorId) return res.status(400).json({ error: 'Нельзя подписаться на себя' });
  const old = db.prepare('SELECT 1 FROM follows WHERE follower_id=? AND creator_id=?').get(user.id, creatorId);
  if (old) db.prepare('DELETE FROM follows WHERE follower_id=? AND creator_id=?').run(user.id, creatorId);
  else {
    db.prepare('INSERT INTO follows (follower_id,creator_id,created_at) VALUES (?,?,?)').run(user.id, creatorId, now());
    notify(creatorId, 'new_follower', `${user.display_name} (@${user.username}) подписался на вас.`, { actorId: user.id, targetType: 'user', targetId: user.id });
  }
  const followers = Number((db.prepare('SELECT COUNT(*) c FROM follows WHERE creator_id=?').get(creatorId) as any)?.c || 0);
  res.json({ following: !old, followers });
});
}
