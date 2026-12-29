import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { videoSelect } from '../../http/video-query.ts';

export function registerLibraryRoutes(app:Express,deps:Pick<RouteDependencies,'db'|'requireAuth'|'hydrateVideos'>) {
const {db,requireAuth,hydrateVideos}=deps;

// USER CENTER / PROFILE / LIBRARY
function libraryQuery(table: string) {
  return `${videoSelect} JOIN ${table} l ON l.video_id=v.id WHERE l.user_id=? ORDER BY l.created_at DESC`;
}
app.get('/api/me/favorites', requireAuth, (req, res) => res.json({ videos: hydrateVideos(db.prepare(libraryQuery('favorites')).all((req as any).user.id) as any[]) }));
app.get('/api/me/watch-later', requireAuth, (req, res) => res.json({ videos: hydrateVideos(db.prepare(libraryQuery('watch_later')).all((req as any).user.id) as any[]) }));
app.get('/api/me/history', requireAuth, (req, res) => res.json({ videos: hydrateVideos(db.prepare(`${videoSelect} JOIN history h ON h.video_id=v.id WHERE h.user_id=? ORDER BY h.last_watched_at DESC`).all((req as any).user.id) as any[]) }));

app.get('/api/me/following', requireAuth, (req, res) => {
  const user = (req as any).user;
  const creators = db.prepare(`
    SELECT u.id,u.username,u.display_name,u.avatar_url,u.bio,
      (SELECT COUNT(*) FROM follows f2 WHERE f2.creator_id=u.id) followers
    FROM follows f JOIN users u ON u.id=f.creator_id
    WHERE f.follower_id=? ORDER BY f.created_at DESC
  `).all(user.id);
  res.json({ creators });
});

app.get('/api/me/summary', requireAuth, (req, res) => {
  const user = (req as any).user;
  const scalar = (sql: string, ...params: any[]) => Number((db.prepare(sql).get(...params) as any)?.c || 0);
  res.json({
    user,
    counts: {
      notifications: scalar('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read_at IS NULL', user.id),
      playlists: scalar('SELECT COUNT(*) c FROM playlists WHERE owner_id=?', user.id),
      favorites: scalar('SELECT COUNT(*) c FROM favorites WHERE user_id=?', user.id),
      watchLater: scalar('SELECT COUNT(*) c FROM watch_later WHERE user_id=?', user.id),
      history: scalar('SELECT COUNT(*) c FROM history WHERE user_id=?', user.id),
      following: scalar('SELECT COUNT(*) c FROM follows WHERE follower_id=?', user.id),
      followers: scalar('SELECT COUNT(*) c FROM follows WHERE creator_id=?', user.id),
      videos: scalar('SELECT COUNT(*) c FROM videos WHERE creator_id=?', user.id),
      messages: scalar(`SELECT COUNT(*) c FROM messages m JOIN conversation_members cm ON cm.conversation_id=m.conversation_id WHERE cm.user_id=? AND (cm.last_read_at IS NULL OR m.created_at>cm.last_read_at) AND m.sender_id<>?`, user.id, user.id)
    }
  });
});

}
