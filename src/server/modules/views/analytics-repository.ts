import {assertReportRows,MAX_REPORT_ROWS} from '../analytics/budget.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { AnalyticsRepository, AnalyticsVideo, AnalyticsSessions, AnalyticsDay, ChannelAnalytics } from './analytics-types.ts';

export function createAnalyticsRepository(db:DatabaseSync,maxRows=MAX_REPORT_ROWS):AnalyticsRepository {
  return {
    channel(ownerId){
      db.exec('BEGIN');
      try{
        assertReportRows(Number(db.prepare('SELECT COUNT(*) c FROM (SELECT 1 FROM video_views vv JOIN videos v ON v.id=vv.video_id WHERE v.creator_id=? LIMIT ?)').get(ownerId,maxRows+1)?.c??0),maxRows);
        const totals=db.prepare('SELECT COUNT(*) videos,COALESCE(SUM(views),0) views,COALESCE(SUM(likes),0) likes,COALESCE(SUM(comments_count),0) comments FROM videos WHERE creator_id=?').get(ownerId) as Pick<ChannelAnalytics['totals'],'videos'|'views'|'likes'|'comments'>;
        const watch=db.prepare('SELECT COALESCE(SUM(vv.watch_seconds),0) watch_seconds,COALESCE(AVG(vv.completion),0) avg_completion FROM video_views vv JOIN videos v ON v.id=vv.video_id WHERE v.creator_id=?').get(ownerId) as Pick<ChannelAnalytics['totals'],'watch_seconds'|'avg_completion'>;
        const followers=Number(db.prepare('SELECT COUNT(*) c FROM follows WHERE creator_id=?').get(ownerId)?.c??0);
        const queue=db.prepare('SELECT status,COUNT(*) c FROM processing_jobs WHERE creator_id=? GROUP BY status').all(ownerId) as ChannelAnalytics['queue'];
        db.exec('COMMIT');
        return {totals:{...totals,...watch,followers},queue};
      }catch(error){db.exec('ROLLBACK');throw error;}
    },
    read(videoId,ownerId){
      db.exec('BEGIN');
      try {
  const video = db.prepare(`
    SELECT
      id,title,thumbnail_url,category,status,visibility,duration_seconds,
      views,likes,dislikes,favorites_count,comments_count,published_at,created_at
    FROM videos
    WHERE id=? AND creator_id=?
  `).get(videoId, ownerId) as AnalyticsVideo|undefined;

  if (!video) {db.exec('COMMIT');return null;}

  assertReportRows(Number(db.prepare('SELECT COUNT(*) c FROM (SELECT 1 FROM video_views WHERE video_id=? LIMIT ?)').get(video.id,maxRows+1)?.c??0),maxRows);
  const sessions = db.prepare(`
    SELECT
      COUNT(*) AS sessions,
      COUNT(DISTINCT CASE WHEN counted=1 THEN viewer_key END) AS credited_viewers,
      COALESCE(SUM(watch_seconds),0) AS watch_seconds,
      COALESCE(AVG(watch_seconds),0) AS avg_watch_seconds,
      COALESCE(AVG(completion),0) AS avg_completion,
      COALESCE(MAX(watch_seconds),0) AS max_watch_seconds
    FROM video_views
    WHERE video_id=?
  `).get(video.id) as AnalyticsSessions;

  const daily = db.prepare(`
    SELECT
      substr(COALESCE(counted_at,created_at),1,10) AS day,
      SUM(CASE WHEN counted=1 THEN 1 ELSE 0 END) AS views,
      COUNT(DISTINCT CASE WHEN counted=1 THEN viewer_key END) AS viewers,
      COALESCE(SUM(watch_seconds),0) AS watch_seconds
    FROM video_views
    WHERE
      video_id=?
      AND datetime(COALESCE(counted_at,created_at)) >= datetime('now','-6 days')
    GROUP BY day
    ORDER BY day ASC
  `).all(video.id) as AnalyticsDay[];


        db.exec('COMMIT');
        return {video,sessions,daily};
      }catch(error){db.exec('ROLLBACK');throw error;}
    }
  };
}
