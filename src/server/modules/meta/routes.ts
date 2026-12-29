import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { routeParam, fail, cleanText } from '../../http/helpers.ts';
import { regionalServiceStatus } from '../../region-service.ts';

export function registerMetaRoutes(app:Express,deps:Pick<RouteDependencies,'db'|'serviceConfig'|'appVersion'>) {
const {db,serviceConfig,appVersion}=deps;
const APP_VERSION=appVersion;
app.get('/api/health', (_req, res) => res.json({
  ok: true,
  service: 'NekoStream API',
  version: APP_VERSION,
  workers: Number(process.env.TRANSCODE_WORKERS || 1)
}));

app.get('/api/region/status', (_req, res) => {
  const { enforcementActive, region, effectiveMode } = regionalServiceStatus(db, serviceConfig);
  res.set('Cache-Control','private, no-store').json({enforcementActive,region,effectiveMode});
});

app.get('/api/meta/categories', (_req, res) => {
  const categories = db.prepare('SELECT id,slug,name,description FROM categories WHERE active=1 ORDER BY sort_order,name').all();
  res.json({ categories, defaultTag: process.env.DEFAULT_VIDEO_TAG || 'NekoStream' });
});
app.get('/api/tags/suggest', (req, res) => {
  const q = `%${cleanText(String(req.query.q || ''), 40)}%`;
  const tags = db.prepare(`
    SELECT t.id,t.name,t.slug,COUNT(vt.video_id) usage_count
    FROM tags t LEFT JOIN video_tags vt ON vt.tag_id=t.id
    WHERE t.name LIKE ? COLLATE NOCASE
    GROUP BY t.id ORDER BY usage_count DESC,t.name LIMIT 20
  `).all(q);
  res.json({ tags });
});

}
