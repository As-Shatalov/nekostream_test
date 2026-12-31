import type { RegionCode, RecommendationWeights } from '../../region-policy.ts';

/** Explicit read-model fields. Other legacy columns are preserved by SELECT v.*. */
export type VideoRow = {
  id:string; creator_id:string; title:string; description:string;
  video_url:string; thumbnail_url:string; category:string;
  visibility:string; status:string; published_at:string; created_at:string;
  duration_seconds:number; views:number; likes:number; dislikes:number;
  favorites_count:number; comments_count:number;
  username:string; creator_name:string; creator_avatar:string; followers:number;
  [legacyColumn:string]:unknown;
};
export type VideoTag = {id:string;name:string;slug:string;source:string};
export type Video = VideoRow & {tags:VideoTag[]};
export type VideoViewer = {id:string;role?:string;home_region?:string|null;region_source?:string|null}|null|undefined;
export type FeedFilters = {category:string;tag:string;q:string};
export type FeedRequest = FeedFilters & {sort:string};
export type Personalization = {
  affinities:ReadonlySet<string>;
  followedCreators:ReadonlySet<string>;
  weights:RecommendationWeights;
};
export type ViewerState = {liked:boolean;disliked:boolean;favorite:boolean;watchLater:boolean;following:boolean};
export type VideoVariant = {height:number;width:number;bitrate:number;url:string;codec:string};
export type SearchCreator = {id:string;username:string;display_name:string;avatar_url:string;bio:string;followers:number};
export type SearchTag = {name:string;slug:string;usage_count:number};
export type VideoSearch = {videos:Video[];creators:SearchCreator[];tags:SearchTag[]};
export type VideoDetail = {video:Video;viewer:ViewerState;variants:VideoVariant[];related:Video[]};

/** No SQLite types in the service contract. Implementations must enforce
 * discovery before LIMIT and return only authorized details. */
export interface VideoRepository {
  feed(filters:FeedFilters):Promise<Video[]>;
  top(since:string):Promise<Video[]>;
  search(query:string):Promise<VideoSearch>;
  personalization(userId:string|undefined,region:RegionCode):Promise<Personalization>;
  detail(id:string,viewer:VideoViewer):Promise<VideoDetail|null>;
}
