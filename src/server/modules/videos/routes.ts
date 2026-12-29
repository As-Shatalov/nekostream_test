import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { routeParam, cleanText } from '../../http/helpers.ts';
import { videoSelect } from '../../http/video-query.ts';
import { scoreRecommendation } from '../../region-policy.ts';
import { resolveInstanceRegionContext } from '../../region-router.ts';
import { recommendationSettingsForRegion } from '../../region-store.ts';
import { canPlayVideo } from '../../video-playback-access.ts';

export function registerVideosRoutes(app: Express, deps: Pick<RouteDependencies, 'db' | 'optionalUser' | 'discoveryConfig' | 'discoveryPredicate' | 'playbackConfig' | 'hydrateVideo' | 'hydrateVideos'>) {
  const { db, optionalUser, discoveryConfig, discoveryPredicate, playbackConfig, hydrateVideo, hydrateVideos } = deps;
// DISCOVERY / SEARCH
app.get('/api/videos', async (req, res) => {
  const sort = String(req.query.sort || 'recommended');
  const category = req.query.category ? String(req.query.category) : '';
  const tag = req.query.tag ? cleanText(String(req.query.tag), 40) : '';
  const q = req.query.q ? cleanText(String(req.query.q), 100) : '';
  const user = await optionalUser(req);
  const params: any[] = [];
  let where = ` WHERE v.status='published' AND v.visibility='public' AND (${discoveryPredicate}) `;
  if (category) { where += ' AND v.category = ? '; params.push(category); }
  if (tag) {
    where += ` AND EXISTS (SELECT 1 FROM video_tags vt JOIN tags t ON t.id=vt.tag_id WHERE vt.video_id=v.id AND t.name=? COLLATE NOCASE) `;
    params.push(tag);
  }
  if (q) {
    where += ` AND (
      v.title LIKE ? OR v.description LIKE ? OR u.display_name LIKE ? OR
      EXISTS (SELECT 1 FROM video_tags vt JOIN tags t ON t.id=vt.tag_id WHERE vt.video_id=v.id AND t.name LIKE ? COLLATE NOCASE)
    ) `;
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  const rows = db.prepare(videoSelect + where + ' ORDER BY v.published_at DESC LIMIT 80').all(...params) as any[];
  if (sort === 'latest') return res.json({ videos: hydrateVideos(rows) });
  if (sort === 'top') return res.json({ videos: hydrateVideos([...rows].sort((a, b) => Number(b.views) - Number(a.views))) });

  const affinities = new Set<string>();
  const followedCreators = new Set<string>();
  if (user) {
    const cats = db.prepare(`SELECT v.category,COUNT(*) c FROM history h JOIN videos v ON v.id=h.video_id WHERE h.user_id=? GROUP BY v.category ORDER BY c DESC LIMIT 3`).all(user.id) as any[];
    cats.forEach(row => affinities.add(row.category));
    const follows = db.prepare('SELECT creator_id FROM follows WHERE follower_id=?').all(user.id) as any[];
    follows.forEach(row => followedCreators.add(row.creator_id));
  }
  // GLOBAL is the legacy default. A verified regional account can use its
  // own weights; until then no phone prefix changes anyone's feed.
  const region = resolveInstanceRegionContext(user, discoveryConfig).recommendationRegion;
  const weights = recommendationSettingsForRegion(db, region);
  const videos = rows.map(video => {
    const score = scoreRecommendation(video, affinities, followedCreators, weights);
    const why = followedCreators.has(video.creator_id)
      ? 'Автор из ваших подписок'
      : affinities.has(video.category)
        ? `Вы часто смотрите ${video.category}`
        : Number(video.views) > 5000 ? 'Популярно сейчас' : 'Свежее видео';
    return { ...hydrateVideo(video), recommendation_score: Number(score.toFixed(3)), why_recommended: why };
  }).sort((a, b) => b.recommendation_score - a.recommendation_score);
  res.json({ videos });
});

app.get('/api/videos/top', (req, res) => {
  const window = String(req.query.window || '7d');
  let since = '1970-01-01T00:00:00.000Z';
  if (window === '24h') since = new Date(Date.now() - 86_400_000).toISOString();
  if (window === '7d') since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const rows = db.prepare(`${videoSelect}
    WHERE v.status='published' AND v.visibility='public' AND (${discoveryPredicate})
    ORDER BY (SELECT COUNT(*) FROM video_views vv WHERE vv.video_id=v.id AND vv.created_at>=?)*50 + v.views DESC
    LIMIT 30`).all(since) as any[];
  res.json({ videos: hydrateVideos(rows) });
});

app.get('/api/search', (req, res) => {
  const raw = cleanText(String(req.query.q || ''), 100);
  const q = `%${raw}%`;
  const videos = db.prepare(videoSelect + ` WHERE v.status='published' AND v.visibility='public' AND (${discoveryPredicate}) AND (
    v.title LIKE ? OR v.description LIKE ? OR EXISTS (
      SELECT 1 FROM video_tags vt JOIN tags t ON t.id=vt.tag_id WHERE vt.video_id=v.id AND t.name LIKE ? COLLATE NOCASE
    )) LIMIT 40`).all(q, q, q) as any[];
  const creators = db.prepare(`SELECT id,username,display_name,avatar_url,bio,(SELECT COUNT(*) FROM follows WHERE creator_id=users.id) followers FROM users WHERE username LIKE ? OR display_name LIKE ? LIMIT 20`).all(q, q);
  const tags = db.prepare(`SELECT t.name,t.slug,COUNT(vt.video_id) usage_count FROM tags t LEFT JOIN video_tags vt ON vt.tag_id=t.id WHERE t.name LIKE ? COLLATE NOCASE GROUP BY t.id ORDER BY usage_count DESC LIMIT 12`).all(q);
  res.json({ videos: hydrateVideos(videos), creators, tags });
});

app.get('/api/videos/:id', async (req, res) => {
  const video = db.prepare(videoSelect + ' WHERE v.id=?').get(routeParam(req, 'id')) as any;
  const user = await optionalUser(req);
  res.set('Cache-Control','private, no-store');
  if (!canPlayVideo(db, playbackConfig, video, user)) return res.status(404).json({ error: 'Видео не найдено' });
  let viewer = { liked: false, disliked: false, favorite: false, watchLater: false, following: false };
  if (user) {
    const reaction = db.prepare('SELECT reaction FROM video_reactions WHERE user_id=? AND video_id=?').get(user.id, video.id) as any;
    viewer = {
      liked: reaction?.reaction === 'like',
      disliked: reaction?.reaction === 'dislike',
      favorite: !!db.prepare('SELECT 1 FROM favorites WHERE user_id=? AND video_id=?').get(user.id, video.id),
      watchLater: !!db.prepare('SELECT 1 FROM watch_later WHERE user_id=? AND video_id=?').get(user.id, video.id),
      following: !!db.prepare('SELECT 1 FROM follows WHERE follower_id=? AND creator_id=?').get(user.id, video.creator_id)
    };
  }
  const related = db.prepare(videoSelect + ` WHERE v.id<>? AND v.status='published' AND v.visibility='public' AND v.category=? AND (${discoveryPredicate}) ORDER BY v.views DESC LIMIT 10`).all(video.id, video.category) as any[];
  const variants = db.prepare('SELECT height,width,bitrate,url,codec FROM video_variants WHERE video_id=? ORDER BY height DESC').all(video.id);
  res.json({ video: hydrateVideo(video), viewer, variants, related: hydrateVideos(related) });
});
}
