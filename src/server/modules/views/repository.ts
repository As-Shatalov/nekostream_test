import {attributeCreditedView} from '../analytics/traffic.ts';
import type { DatabaseSync } from 'node:sqlite';
import { canPlayVideo, type PlaybackConfig } from '../../video-playback-access.ts';
import type { ViewRepository, ViewTransaction, ViewVideo, ViewSession } from './types.ts';

export function createViewRepository(db:DatabaseSync,playback:PlaybackConfig):ViewRepository {
  const tx:ViewTransaction={
    findPlayable(id,viewer){
      const video=db.prepare('SELECT id,creator_id,duration_seconds,views,status,visibility FROM videos WHERE id=?').get(id) as ViewVideo|undefined;
      // Studio previews of unfinished/blocked videos do not create metrics.
      return video?.status==='published'&&canPlayVideo(db,playback,video,viewer)?video:null;
    },
    findSession(videoId,sessionId,viewerKey){
      return (db.prepare(`SELECT id,watch_seconds,counted,created_at,last_seen_at,current_position,completion
        FROM video_views WHERE video_id=? AND session_id=? AND viewer_key=?
        ORDER BY created_at,id LIMIT 1`).get(videoId,sessionId,viewerKey) as ViewSession|undefined)??null;
    },
    insertSession(id,report,update){
      db.prepare(`INSERT INTO video_views(id,video_id,user_id,session_id,viewer_key,watch_seconds,current_position,completion,counted,counted_at,last_seen_at,created_at)
        VALUES (?,?,?,?,?,?,?,?,0,NULL,?,?)`).run(id,report.videoId,report.viewer?.id??null,report.progress.sessionId,report.viewerKey,update.watchSeconds,update.currentTime,update.completion,update.stamp,update.stamp);
    },
    updateSession(id,update){
      db.prepare('UPDATE video_views SET watch_seconds=?,current_position=?,completion=?,last_seen_at=? WHERE id=?')
        .run(update.watchSeconds,update.currentTime,update.completion,update.stamp,id);
    },
    readCoverage(id){
      const row=db.prepare('SELECT duration_seconds,bins_json FROM video_view_coverage WHERE view_id=?').get(id);
      if(!row)return null;
      return {duration:Number(row.duration_seconds),bins:JSON.parse(String(row.bins_json)) as number[]};
    },
    saveCoverage(id,coverage){
      db.prepare(`INSERT INTO video_view_coverage(view_id,duration_seconds,bins_json) VALUES (?,?,?)
        ON CONFLICT(view_id) DO UPDATE SET bins_json=excluded.bins_json`).run(id,coverage.duration,JSON.stringify(coverage.bins));
    },
    hasRecentCredit(videoId,viewerKey,cutoff,id){
      return !!db.prepare('SELECT 1 FROM video_views WHERE video_id=? AND viewer_key=? AND counted=1 AND counted_at>=? AND id<>? LIMIT 1').get(videoId,viewerKey,cutoff,id);
    },
    credit(videoId,id,stamp){
      db.prepare('UPDATE video_views SET counted=1,counted_at=? WHERE id=?').run(stamp,id);
      db.prepare('UPDATE videos SET views=views+1 WHERE id=?').run(videoId);
    },
    attributeCredit(impressionId,videoId,viewerKey,viewId,stamp){attributeCreditedView(db,impressionId,videoId,viewerKey,viewId,stamp);},
    saveHistory(userId,videoId,position,stamp){
      db.prepare(`INSERT INTO history(user_id,video_id,progress_seconds,last_watched_at) VALUES (?,?,?,?)
        ON CONFLICT(user_id,video_id) DO UPDATE SET progress_seconds=excluded.progress_seconds,last_watched_at=excluded.last_watched_at`)
        .run(userId,videoId,position,stamp);
    },
    publicViews(id){return Number(db.prepare('SELECT views FROM videos WHERE id=?').get(id)?.views??0);}
  };
  return {
    transaction<T>(work:(tx:ViewTransaction)=>T):T {
      db.exec('BEGIN IMMEDIATE');
      try{
        const result=work(tx);
        db.exec('COMMIT');
        return result;
      }catch(error){db.exec('ROLLBACK');throw error;}
    }
  };
}
