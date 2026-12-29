import type { DatabaseSync } from 'node:sqlite';
import { now, uid, slugify } from './values.ts';

export type TagRow = {id:string;name:string;slug:string;system:number;created_at:string};

export function createTagRepository(db:DatabaseSync) {
function ensureTag(name: string, system = false) {
  const clean = name.normalize('NFKC').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!clean) return null;
  const existing = db.prepare('SELECT * FROM tags WHERE name = ? COLLATE NOCASE').get(clean) as TagRow | undefined;
  if (existing) return existing;
  const row = { id: uid(), name: clean, slug: slugify(clean), system: system ? 1 : 0, created_at: now() };
  let slug = row.slug;
  let suffix = 1;
  while (db.prepare('SELECT 1 FROM tags WHERE slug=?').get(slug)) slug = `${row.slug}-${suffix++}`;
  db.prepare('INSERT INTO tags (id,slug,name,system,created_at) VALUES (?,?,?,?,?)').run(row.id, slug, row.name, row.system, row.created_at);
  return { ...row, slug };
}

function setVideoTags(videoId: string, names: string[], source: 'user' | 'system' = 'user') {
  const unique = [...new Set(names.map(x => x.normalize('NFKC').trim()).filter(Boolean))].slice(0, 12);
  db.prepare('DELETE FROM video_tags WHERE video_id=?').run(videoId);
  const insert = db.prepare('INSERT OR IGNORE INTO video_tags (video_id,tag_id,source,created_at) VALUES (?,?,?,?)');
  for (const name of unique) {
    const tag = ensureTag(name, source === 'system');
    if (tag) insert.run(videoId, tag.id, source, now());
  }
}

function getVideoTags(videoId: string) {
  return db.prepare(`
    SELECT t.id,t.name,t.slug,vt.source
    FROM video_tags vt JOIN tags t ON t.id=vt.tag_id
    WHERE vt.video_id=? ORDER BY t.name COLLATE NOCASE
  `).all(videoId);
}
return {ensureTag,setVideoTags,getVideoTags};
}
