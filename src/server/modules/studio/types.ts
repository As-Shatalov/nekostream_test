import type {Video,VideoRow} from '../videos/types.ts';
export type StudioMetadata={title:string;description:string;category:string;visibility:'public'|'unlisted'|'private';tags:string[]};
export type StudioVideo=VideoRow&{moderation_state:string;original_video_url:string;thumbnail_source:string;thumbnail_time_seconds:number};
export type ThumbnailVideo={id:string;title:string;thumbnail_url:string;thumbnail_source:string;thumbnail_time_seconds:number;original_video_url:string;video_url:string;duration_seconds:number};
export type ThumbnailCandidate={id:string;time_seconds:number;url:string;kind:string;created_at:string};
export type StudioStatus={id:string;title:string;status:string;visibility:string;video_url:string;original_video_url:string;hls_master_url:string;thumbnail_url:string;processing_progress:number;processing_stage:string;processing_error:string|null;created_at:string};
export class StudioError extends Error {
  constructor(public readonly status:400|404|409,message:string){super(message);}
}
