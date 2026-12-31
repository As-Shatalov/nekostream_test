import type { DatabaseSync } from 'node:sqlite';
import { canPlayVideo,type PlaybackConfig } from '../../video-playback-access.ts';
import type { EngagementVideo,Viewer } from './types.ts';

/** Public interactions are only meaningful for published, playable videos.
 * The existing playback flag and owner/staff privacy exceptions are respected. */
export function findEngagementVideo(db:DatabaseSync,config:PlaybackConfig,id:string,viewer:Viewer):EngagementVideo|null {
  const video=db.prepare('SELECT id,creator_id,title,status,visibility FROM videos WHERE id=?').get(id) as EngagementVideo|undefined;
  return video?.status==='published'&&canPlayVideo(db,config,video,viewer)?video:null;
}
