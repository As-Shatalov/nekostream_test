import type {DatabaseSync,SQLInputValue} from 'node:sqlite';
import {videoSelect} from '../../http/video-query.ts';
import {VIEWER_VIDEO_IN_PLAYLIST_SQL} from '../../playlist-access.ts';
import type {PlaybackConfig} from '../../video-playback-access.ts';
import {inTransaction} from '../../database/transaction.ts';
import type {Video,VideoRow} from '../videos/types.ts';
import type {LibraryRepository,LibraryViewer,LibraryKind,FollowingCreator} from './types.ts';
const order:Record<LibraryKind,string>={favorites:'created_at',watch_later:'created_at',history:'last_watched_at'};
export function createLibraryRepository(db:DatabaseSync,playback:PlaybackConfig,hydrate:(rows:VideoRow[])=>Video[]):LibraryRepository {
  const predicate=VIEWER_VIDEO_IN_PLAYLIST_SQL+(playback.playbackEnabled?" AND NOT EXISTS (SELECT 1 FROM video_region_rules rr WHERE rr.video_id=v.id AND rr.region_code IN ('GLOBAL',?) AND rr.mode='blocked')":'');
  const args=(viewer:LibraryViewer):SQLInputValue[]=>[viewer.id,viewer.id,['admin','moderator'].includes(viewer.role??'')?1:0,...(playback.playbackEnabled?[playback.region]:[])];
  const where=(kind:LibraryKind)=>` JOIN ${kind} l ON l.video_id=v.id WHERE l.user_id=? AND (${predicate})`;
  return {
    videos(kind,viewer){return inTransaction(db,'read',()=>hydrate(db.prepare(videoSelect+where(kind)+' ORDER BY l.'+order[kind]+' DESC').all(...args(viewer)) as VideoRow[]));},
    following(userId){return db.prepare(`SELECT u.id,u.username,u.display_name,u.avatar_url,u.bio,(SELECT COUNT(*) FROM follows f2 WHERE f2.creator_id=u.id) followers FROM follows f JOIN users u ON u.id=f.creator_id WHERE f.follower_id=? ORDER BY f.created_at DESC`).all(userId) as FollowingCreator[];},
    counts(viewer){return inTransaction(db,'read',()=>{
      const scalar=(sql:string,...params:SQLInputValue[])=>Number(db.prepare(sql).get(...params)?.c??0);
      const count=(kind:LibraryKind)=>scalar('SELECT COUNT(*) c FROM videos v'+where(kind),...args(viewer));
      const id=viewer.id;
      return {notifications:scalar('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read_at IS NULL',id),
        playlists:scalar('SELECT COUNT(*) c FROM playlists WHERE owner_id=?',id),favorites:count('favorites'),watchLater:count('watch_later'),history:count('history'),
        following:scalar('SELECT COUNT(*) c FROM follows WHERE follower_id=?',id),followers:scalar('SELECT COUNT(*) c FROM follows WHERE creator_id=?',id),
        videos:scalar('SELECT COUNT(*) c FROM videos WHERE creator_id=?',id),
        messages:scalar('SELECT COUNT(*) c FROM messages m JOIN conversation_members cm ON cm.conversation_id=m.conversation_id WHERE cm.user_id=? AND (cm.last_read_at IS NULL OR m.created_at>cm.last_read_at) AND m.sender_id<>?',id,id)};
    });}
  };
}
