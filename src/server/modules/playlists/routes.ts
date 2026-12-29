import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { z } from 'zod';
import { routeParam, fail, cleanText } from '../../http/helpers.ts';
import { videoSelect } from '../../http/video-query.ts';
import { canViewPlaylistVideo, playlistSummaryColumns, playlistVideoRowsQuery } from '../../playlist-access.ts';

export function registerPlaylistsRoutes(app: Express, deps: Pick<RouteDependencies, 'db' | 'optionalUser' | 'requireAuth' | 'writeLimit' | 'now' | 'uid' | 'hydrateVideos' | 'discoveryPredicate'>) {
  const { db, optionalUser, requireAuth, writeLimit, now, uid, hydrateVideos, discoveryPredicate } = deps;
app.get('/api/me/playlists', requireAuth, (req, res) => {
  const user = (req as any).user;
  const videoId = typeof req.query.videoId === 'string' ? req.query.videoId : '';
  const audience = ['admin', 'moderator'].includes(user.role) ? 'staff' : 'owner';
  const base = `SELECT p.*, ${playlistSummaryColumns(audience, discoveryPredicate)}`;
  const playlists = videoId
    ? db.prepare(base + `,(SELECT COUNT(*) FROM playlist_items pi WHERE pi.playlist_id=p.id AND pi.video_id=?) contains_video FROM playlists p WHERE p.owner_id=? ORDER BY p.updated_at DESC`).all(videoId, user.id)
    : db.prepare(base + `,0 contains_video FROM playlists p WHERE p.owner_id=? ORDER BY p.updated_at DESC`).all(user.id);
  res.json({ playlists });
});
app.post('/api/me/playlists', writeLimit, requireAuth, (req, res) => {
  try {
    const user = (req as any).user;
    const data = z.object({ title: z.string().min(1).max(100), description: z.string().max(1000).default(''), visibility: z.enum(['public', 'unlisted', 'private']).default('private') }).parse(req.body);
    const id = uid(); const t = now();
    db.prepare('INSERT INTO playlists (id,owner_id,title,description,visibility,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, user.id, cleanText(data.title, 100), cleanText(data.description, 1000), data.visibility, t, t);
    res.status(201).json({ playlist: db.prepare('SELECT * FROM playlists WHERE id=?').get(id) });
  } catch (error) { fail(res, error); }
});

app.patch('/api/me/playlists/:id', writeLimit, requireAuth, (req, res) => {
  try {
    const user = (req as any).user;
    const id = routeParam(req, 'id');
    const current = db.prepare('SELECT * FROM playlists WHERE id=? AND owner_id=?').get(id, user.id) as any;
    if (!current) return res.status(404).json({ error: 'Плейлист не найден' });
    const data = z.object({
      title: z.string().min(1).max(100).optional(),
      description: z.string().max(1000).optional(),
      visibility: z.enum(['public', 'unlisted', 'private']).optional()
    }).parse(req.body);
    const title = data.title === undefined ? current.title : cleanText(data.title, 100);
    const description = data.description === undefined ? current.description : cleanText(data.description, 1000);
    const visibility = data.visibility ?? current.visibility;
    db.prepare('UPDATE playlists SET title=?,description=?,visibility=?,updated_at=? WHERE id=? AND owner_id=?')
      .run(title, description, visibility, now(), id, user.id);
    res.json({ playlist: db.prepare('SELECT * FROM playlists WHERE id=?').get(id) });
  } catch (error) { fail(res, error); }
});

app.delete('/api/me/playlists/:id', writeLimit, requireAuth, (req, res) => {
  const user = (req as any).user;
  const id = routeParam(req, 'id');
  const playlist = db.prepare('SELECT id FROM playlists WHERE id=? AND owner_id=?').get(id, user.id);
  if (!playlist) return res.status(404).json({ error: 'Плейлист не найден' });
  db.prepare('DELETE FROM playlists WHERE id=? AND owner_id=?').run(id, user.id);
  res.json({ ok: true });
});
app.get('/api/playlists/:id', async (req, res) => {
  const playlist = db.prepare(`SELECT p.*,u.username,u.display_name owner_name FROM playlists p JOIN users u ON u.id=p.owner_id WHERE p.id=?`).get(routeParam(req, 'id')) as any;
  if (!playlist) return res.status(404).json({ error: 'Плейлист не найден' });
  const viewer = await optionalUser(req);
  if (playlist.visibility === 'private' && viewer?.id !== playlist.owner_id) return res.status(404).json({ error: 'Плейлист не найден' });
  const isStaff = !!viewer && ['moderator', 'admin'].includes(viewer.role);
  const videos = db.prepare(playlistVideoRowsQuery(videoSelect, discoveryPredicate))
    .all(routeParam(req, 'id'), viewer?.id || '', isStaff ? 1 : 0) as any[];
  res.json({ playlist, videos: hydrateVideos(videos) });
});
app.post('/api/playlists/:id/videos/:videoId', writeLimit, requireAuth, (req, res) => {
  const user = (req as any).user;
  const playlistId = routeParam(req, 'id');
  const videoId = routeParam(req, 'videoId');
  const playlist = db.prepare('SELECT * FROM playlists WHERE id=? AND owner_id=?').get(playlistId, user.id) as any;
  if (!playlist) return res.status(404).json({ error: 'Плейлист не найден' });
  const old = db.prepare('SELECT 1 FROM playlist_items WHERE playlist_id=? AND video_id=?').get(playlistId, videoId);
  if (!old) {
    // Removing an old entry remains possible even if the video became private later.
    // New entries must be videos the playlist owner is allowed to view.
    const candidate = db.prepare('SELECT creator_id,status,visibility FROM videos WHERE id=?').get(videoId) as
      { creator_id: string; status: string; visibility: string } | undefined;
    if (!canViewPlaylistVideo(candidate, user)) return res.status(404).json({ error: 'Видео не найдено' });
  }
  if (old) db.prepare('DELETE FROM playlist_items WHERE playlist_id=? AND video_id=?').run(playlistId, videoId);
  else {
    const position = Number((db.prepare('SELECT COALESCE(MAX(position),-1)+1 p FROM playlist_items WHERE playlist_id=?').get(playlistId) as any).p || 0);
    db.prepare('INSERT INTO playlist_items (playlist_id,video_id,position,added_at) VALUES (?,?,?,?)').run(playlistId, videoId, position, now());
  }
  db.prepare('UPDATE playlists SET updated_at=? WHERE id=?').run(now(), playlistId);
  res.json({ active: !old });
});

app.get('/api/creator/:username', async (req, res) => {
  const creator = db.prepare(`SELECT id,username,display_name,avatar_url,banner_url,bio,created_at,(SELECT COUNT(*) FROM follows WHERE creator_id=users.id) followers FROM users WHERE username=?`).get(routeParam(req, 'username')) as any;
  if (!creator) return res.status(404).json({ error: 'Автор не найден' });
  const videos = db.prepare(videoSelect + ` WHERE v.creator_id=? AND v.status='published' AND v.visibility='public' AND (${discoveryPredicate}) ORDER BY v.published_at DESC`).all(creator.id) as any[];
  const playlists = db.prepare(`SELECT p.id,p.title,p.description,p.visibility,p.updated_at,${playlistSummaryColumns('public', discoveryPredicate)} FROM playlists p WHERE p.owner_id=? AND p.visibility='public' ORDER BY p.updated_at DESC LIMIT 20`).all(creator.id);
  const viewer = await optionalUser(req);
  const following = viewer ? !!db.prepare('SELECT 1 FROM follows WHERE follower_id=? AND creator_id=?').get(viewer.id, creator.id) : false;
  res.json({ creator, videos: hydrateVideos(videos), playlists, viewer: { following, isOwner: viewer?.id === creator.id } });
});
}
