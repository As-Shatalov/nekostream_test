import type { DatabaseSync } from 'node:sqlite';
import type { AnalyticsRepository, AnalyticsVideo, AnalyticsSessions, AnalyticsDay } from './analytics-types.ts';

export function createAnalyticsRepository(db:DatabaseSync):AnalyticsRepository {
  return {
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
