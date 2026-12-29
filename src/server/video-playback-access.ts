import type { DatabaseSync } from 'node:sqlite';
import type { Request, RequestHandler } from 'express';
import { validStorageSegment } from './storage.ts';
import { canViewPlaylistVideo } from './playlist-access.ts';
import { resolveContentMode, type DiscoveryConfig } from './region-router.ts';

export type PlaybackConfig = DiscoveryConfig & { playbackEnabled: boolean };
type Viewer = { id: string; role?: string } | null | undefined;
type Video = { id: string; creator_id: string; status: string; visibility: string };

export function readPlaybackConfig(config: DiscoveryConfig, raw?: string): PlaybackConfig {
  const value = raw ?? 'false';
  if (!['true','false'].includes(value)) throw new Error('REGION_PLAYBACK_ENFORCEMENT must be true or false');
  if (value === 'true' && !config.enabled) throw new Error('REGION_PLAYBACK_ENFORCEMENT requires REGION_DISCOVERY_FILTER=true');
  return {...config, playbackEnabled:value === 'true'};
}

/** No owner/staff exception to regional playback restrictions.
 * Existing privacy permission remains necessary even with a regional allow. */
export function canPlayVideo(db: DatabaseSync, config: PlaybackConfig, video: Video | null | undefined, viewer: Viewer): boolean {
  if (!video || !canViewPlaylistVideo(video,viewer)) return false;
  return !config.playbackEnabled || resolveContentMode(db,config.region,video.id) !== 'blocked';
}

/** NekoStream generates ASCII file names and UUID directories. Reject aliases
 * rather than authorize one path and let express.static decode another.
 * This also rejects encoded slashes, traversal and Windows backslashes/ADS. */
export function canonicalMediaPath(path: string, kind: 'uploads' | 'media'): string[] | null {
  if (!path.startsWith('/')) return null;
  const segments = path.slice(1).split('/');
  if ((kind === 'uploads' && segments.length !== 1) || (kind === 'media' && segments.length < 2)) return null;
  if (segments.some(s => !validStorageSegment(s))) return null;
  return segments;
}

export function createVideoMediaGuard(
  db: DatabaseSync, config: PlaybackConfig, kind: 'uploads' | 'media',
  loadViewer: (req: Request) => Promise<Viewer>
): RequestHandler {
  function findVideos(segments: string[]): Video[] {
    if (kind === 'media') {
      return db.prepare('SELECT id,creator_id,status,visibility FROM videos WHERE id=?').all(segments[0]) as Video[];
    }
    const url = '/uploads/' + segments[0];
    return db.prepare('SELECT id,creator_id,status,visibility FROM videos WHERE original_video_url=? OR thumbnail_url=?').all(url,url) as Video[];
  }
  return async (req,res,next) => {
    // Privacy and policy can change after a request. Do not let a shared cache
    // reuse protected bytes or a previous denial for another viewer.
    res.set('Cache-Control','private, no-store');
    try {
      const segments=canonicalMediaPath(req.path,kind);
      if (!segments) return res.status(404).end();
      let videos=findVideos(segments);
      if (!videos.length) return res.status(404).end();
      let viewer: Viewer=null;
      if (videos.some(v=>!canViewPlaylistVideo(v,null))) {
        viewer=await loadViewer(req);
        videos=findVideos(segments);
      }
      // Shared file references must all pass, never select an arbitrary row.
      if (!videos.length || !videos.every(v=>canPlayVideo(db,config,v,viewer))) return res.status(404).end();
      next();
    } catch (error) { next(error); }
  };
}
