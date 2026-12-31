export type AnalyticsVideo={id:string;title:string;thumbnail_url:string;category:string;status:string;visibility:string;duration_seconds:number;views:number;likes:number;dislikes:number;favorites_count:number;comments_count:number;published_at:string;created_at:string};
export type AnalyticsSessions={sessions:number;credited_viewers:number;watch_seconds:number;avg_watch_seconds:number;avg_completion:number;max_watch_seconds:number};
export type AnalyticsDay={day:string;views:number;viewers:number;watch_seconds:number};
export type ChannelAnalytics={totals:{videos:number;views:number;likes:number;comments:number;watch_seconds:number;avg_completion:number;followers:number};queue:{status:string;c:number}[]};
export interface AnalyticsRepository {
  channel(ownerId:string):ChannelAnalytics;
  read(videoId:string,ownerId:string):{video:AnalyticsVideo;sessions:AnalyticsSessions;daily:AnalyticsDay[]}|null;
}
