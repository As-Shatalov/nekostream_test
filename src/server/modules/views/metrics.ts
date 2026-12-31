import 'dotenv/config';
import type { Request } from 'express';
import type { ViewViewer } from './types.ts';
import { createHash } from 'node:crypto';

export const VIEW_COUNT_AFTER_SECONDS = Math.max(1, Math.min(120, Number(process.env.VIEW_COUNT_AFTER_SECONDS || 10) || 10));
export const VIEW_DEDUPE_MINUTES = Math.max(1, Math.min(24 * 60, Number(process.env.VIEW_DEDUPE_MINUTES || 60) || 60));
export const VIEW_KEY_SECRET = process.env.VIEW_KEY_SECRET || process.env.JWT_SECRET || 'nekostream-dev-view-key';

export function buildViewerKey(req: Request, user: ViewViewer) {
  const identity = user
    ? `user:${user.id}`
    : `anon:${req.ip || req.socket.remoteAddress || 'unknown'}:${req.get('user-agent') || 'unknown'}`;

  return createHash('sha256')
    .update(`${VIEW_KEY_SECRET}:${identity}`)
    .digest('hex');
}

export function thresholdForVideo(durationSeconds: number) {
  if (Number.isFinite(durationSeconds) && durationSeconds > 0 && durationSeconds < VIEW_COUNT_AFTER_SECONDS) {
    return Math.max(1, durationSeconds / 2);
  }

  return VIEW_COUNT_AFTER_SECONDS;
}
