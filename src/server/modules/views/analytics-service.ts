import type { AnalyticsRepository } from './analytics-types.ts';
import { VIEW_COUNT_AFTER_SECONDS, VIEW_DEDUPE_MINUTES, thresholdForVideo } from './metrics.ts';

export function createAnalyticsService(analytics:AnalyticsRepository) {
  return {
    channel(ownerId:string){return analytics.channel(ownerId);},
    read(videoId:string,ownerId:string){
      const snapshot=analytics.read(videoId,ownerId);
      if(!snapshot)return null;
      const {video,sessions,daily}=snapshot;
  return {
    video,
    summary: {
      public_views: Number(video.views || 0),
      credited_viewers: Number(sessions.credited_viewers || 0),
      sessions: Number(sessions.sessions || 0),
      watch_seconds: Number(sessions.watch_seconds || 0),
      avg_watch_seconds: Number(sessions.avg_watch_seconds || 0),
      avg_completion: Number(sessions.avg_completion || 0),
      max_watch_seconds: Number(sessions.max_watch_seconds || 0),
      likes: Number(video.likes || 0),
      dislikes: Number(video.dislikes || 0),
      favorites: Number(video.favorites_count || 0),
      comments: Number(video.comments_count || 0)
    },
    daily,
    viewRule: {
      countAfterSeconds: thresholdForVideo(Number(video.duration_seconds || 0)),
      dedupeMinutes: VIEW_DEDUPE_MINUTES,
      shortVideoRule: `Если ролик короче ${VIEW_COUNT_AFTER_SECONDS} секунд, просмотр считается после 50% длительности.`
    }
  };
    }
  };
}
