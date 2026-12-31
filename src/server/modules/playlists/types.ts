import type {Video} from '../videos/types.ts';
export type Visibility='public'|'unlisted'|'private';
export type PlaylistViewer={id:string;role?:string};
export type PlaylistFields={title:string;description:string;visibility:Visibility};
export type PlaylistRow=PlaylistFields&{id:string;owner_id:string;created_at:string;updated_at:string};
export type PlaylistDetailRow=PlaylistRow&{username:string;owner_name:string};
export type PlaylistSummary=PlaylistRow&{item_count:number;cover_url:string|null;contains_video:number};
export type Creator={id:string;username:string;display_name:string;avatar_url:string;banner_url:string;bio:string;created_at:string;followers:number};
export type CreatorPlaylist=Pick<PlaylistRow,'id'|'title'|'description'|'visibility'|'updated_at'>&{item_count:number;cover_url:string|null};
export interface PlaylistTransaction {
  owned(id:string,ownerId:string):PlaylistRow|null;
  list(viewer:PlaylistViewer,videoId:string):PlaylistSummary[];
  insert(row:PlaylistRow):void;
  update(id:string,ownerId:string,fields:PlaylistFields,stamp:string):void;
  remove(id:string,ownerId:string):void;
  detail(id:string):PlaylistDetailRow|null;
  videos(id:string,viewer:PlaylistViewer|null):Video[];
  contains(id:string,videoId:string):boolean;
  canAdd(videoId:string,viewer:PlaylistViewer):boolean;
  toggleItem(id:string,videoId:string,active:boolean,stamp:string):void;
  creator(username:string):Creator|null;
  creatorVideos(id:string):Video[];
  creatorPlaylists(id:string):CreatorPlaylist[];
  following(userId:string,creatorId:string):boolean;
}
export interface PlaylistRepository {transaction<T>(mode:'read'|'write',work:(tx:PlaylistTransaction)=>T):T;}
