import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { z } from 'zod';
import { routeParam, fail, cleanText } from '../../http/helpers.ts';

export function registerCommentsRoutes(app: Express, deps: Pick<RouteDependencies, 'db' | 'optionalUser' | 'requireAuth' | 'writeLimit' | 'now' | 'uid' | 'notify'>) {
  const { db, optionalUser, requireAuth, writeLimit, now, uid, notify } = deps;
// COMMENTS
const commentSelect = `
  SELECT
    c.*,
    u.username,
    u.display_name,
    u.avatar_url,
    u.comment_name_mode,
    CASE WHEN u.comment_name_mode='username' THEN '@' || u.username ELSE u.display_name END AS author_label,
    CASE
      WHEN cl.user_id IS NOT NULL THEN 'like'
      WHEN cd.user_id IS NOT NULL THEN 'dislike'
      ELSE 'none'
    END AS viewer_reaction
  FROM comments c
  JOIN users u ON u.id=c.user_id
  LEFT JOIN comment_likes cl ON cl.comment_id=c.id AND cl.user_id=?
  LEFT JOIN comment_dislikes cd ON cd.comment_id=c.id AND cd.user_id=?
`;

app.get('/api/videos/:id/comments', async (req, res) => {
  const viewer = await optionalUser(req);
  const viewerId = viewer?.id || '';
  const rows = db.prepare(`${commentSelect} WHERE c.video_id=? AND c.hidden=0 ORDER BY c.pinned DESC,(c.likes-c.dislikes) DESC,c.created_at DESC`).all(viewerId, viewerId, routeParam(req, 'id'));
  res.json({ comments: rows });
});
app.post('/api/videos/:id/comments', writeLimit, requireAuth, (req, res) => {
  try {
    const user = (req as any).user;
    const videoId = routeParam(req, 'id');
    const data = z.object({ body: z.string().trim().min(1).max(2000), parentId: z.string().nullable().optional() }).parse(req.body);
    let parentId: string | null = null;
    let replyTarget: any = null;
    if (data.parentId) {
      replyTarget = db.prepare('SELECT id,parent_id,user_id FROM comments WHERE id=? AND video_id=? AND hidden=0').get(data.parentId, videoId) as any;
      if (!replyTarget) return res.status(400).json({ error: 'Комментарий для ответа не найден' });
      parentId = replyTarget.parent_id || replyTarget.id;
    }

    const id = uid();
    const body = cleanText(data.body, 2000);
    db.prepare('INSERT INTO comments (id,video_id,user_id,parent_id,body,created_at) VALUES (?,?,?,?,?,?)').run(id, videoId, user.id, parentId, body, now());
    db.prepare('UPDATE videos SET comments_count=comments_count+1 WHERE id=?').run(videoId);
    const video = db.prepare('SELECT creator_id,title FROM videos WHERE id=?').get(videoId) as any;

    if (replyTarget && replyTarget.user_id !== user.id) {
      notify(replyTarget.user_id, 'comment_reply', `${user.display_name} (@${user.username}) ответил на ваш комментарий.`, { actorId: user.id, targetType: 'video', targetId: videoId, context: { commentBody: body } });
    }
    if (video && video.creator_id !== user.id && video.creator_id !== replyTarget?.user_id) {
      notify(video.creator_id, 'comment', `${user.display_name} (@${user.username}) оставил комментарий к «${video.title}».`, { actorId: user.id, targetType: 'video', targetId: videoId, context: { commentBody: body } });
    }

    const row = db.prepare(`${commentSelect} WHERE c.id=?`).get(user.id, user.id, id);
    res.status(201).json({ comment: row });
  } catch (error) { fail(res, error); }
});

app.post('/api/comments/:id/reaction', writeLimit, requireAuth, (req, res) => {
  try {
    const user = (req as any).user;
    const commentId = routeParam(req, 'id');
    const { reaction } = z.object({ reaction: z.enum(['like', 'dislike', 'none']) }).parse(req.body);
    const liked = !!db.prepare('SELECT 1 FROM comment_likes WHERE user_id=? AND comment_id=?').get(user.id, commentId);
    const disliked = !!db.prepare('SELECT 1 FROM comment_dislikes WHERE user_id=? AND comment_id=?').get(user.id, commentId);

    if (liked) {
      db.prepare('DELETE FROM comment_likes WHERE user_id=? AND comment_id=?').run(user.id, commentId);
      db.prepare('UPDATE comments SET likes=MAX(0,likes-1) WHERE id=?').run(commentId);
    }
    if (disliked) {
      db.prepare('DELETE FROM comment_dislikes WHERE user_id=? AND comment_id=?').run(user.id, commentId);
      db.prepare('UPDATE comments SET dislikes=MAX(0,dislikes-1) WHERE id=?').run(commentId);
    }

    if (reaction === 'like') {
      db.prepare('INSERT OR IGNORE INTO comment_likes (user_id,comment_id,created_at) VALUES (?,?,?)').run(user.id, commentId, now());
      db.prepare('UPDATE comments SET likes=likes+1 WHERE id=?').run(commentId);
    } else if (reaction === 'dislike') {
      db.prepare('INSERT OR IGNORE INTO comment_dislikes (user_id,comment_id,created_at) VALUES (?,?,?)').run(user.id, commentId, now());
      db.prepare('UPDATE comments SET dislikes=dislikes+1 WHERE id=?').run(commentId);
    }

    const counts = db.prepare('SELECT likes,dislikes FROM comments WHERE id=?').get(commentId) as any;
    res.json({ reaction, likes: Number(counts?.likes || 0), dislikes: Number(counts?.dislikes || 0) });
  } catch (error) { fail(res, error); }
});

// Legacy endpoint kept for older clients during the 6.x transition.
app.post('/api/comments/:id/like', writeLimit, requireAuth, (req, res) => {
  const user = (req as any).user;
  const commentId = routeParam(req, 'id');
  const old = db.prepare('SELECT 1 FROM comment_likes WHERE user_id=? AND comment_id=?').get(user.id, commentId);
  if (old) {
    db.prepare('DELETE FROM comment_likes WHERE user_id=? AND comment_id=?').run(user.id, commentId);
    db.prepare('UPDATE comments SET likes=MAX(0,likes-1) WHERE id=?').run(commentId);
  } else {
    const hadDislike = !!db.prepare('SELECT 1 FROM comment_dislikes WHERE user_id=? AND comment_id=?').get(user.id, commentId);
    db.prepare('DELETE FROM comment_dislikes WHERE user_id=? AND comment_id=?').run(user.id, commentId);
    db.prepare('INSERT INTO comment_likes (user_id,comment_id,created_at) VALUES (?,?,?)').run(user.id, commentId, now());
    db.prepare(`UPDATE comments SET likes=likes+1${hadDislike ? ',dislikes=MAX(0,dislikes-1)' : ''} WHERE id=?`).run(commentId);
  }
  const counts = db.prepare('SELECT likes,dislikes FROM comments WHERE id=?').get(commentId) as any;
  res.json({ liked: !old, likes: Number(counts?.likes || 0), dislikes: Number(counts?.dislikes || 0) });
});
}
