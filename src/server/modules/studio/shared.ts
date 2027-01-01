import type { Request, Response, NextFunction } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { activeJobCount,MAX_ACTIVE_JOBS,QUEUE_FULL_MESSAGE } from '../processing/repository.ts';
import { cleanText } from '../../http/helpers.ts';

export function parseTags(raw: unknown, fallback = false) {
  if (raw === undefined && fallback) return [process.env.DEFAULT_VIDEO_TAG || 'NekoStream'];
  const parts = Array.isArray(raw) ? raw.map(String) : String(raw ?? '').split(',');
  return [...new Set(parts.map(value => cleanText(value, 40)).filter(value => value.length >= 1))].slice(0, 12);
}

export function createStudioHelpers({db}:Pick<RouteDependencies,'db'>) {
function assertCategory(name: string) {
  const row = db.prepare('SELECT name FROM categories WHERE active=1 AND name=? COLLATE NOCASE').get(name) as any;
  if (!row) throw new Error('Такой категории нет или она отключена');
  return row.name as string;
}
function queueQuota(req: Request, res: Response, next: NextFunction) {
  const user = (req as any).user;
  const count=activeJobCount(db,user.id);
  if(count>=MAX_ACTIVE_JOBS)return res.status(429).json({error:QUEUE_FULL_MESSAGE});
  next();
}
return {assertCategory,queueQuota};
}
