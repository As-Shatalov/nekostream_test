import type { Actor,Viewer,EngagementVideo,Reaction,ReactionCounts } from '../engagement/types.ts';

export type CommentRow={id:string;video_id:string;user_id:string;parent_id:string|null;body:string;created_at:string;hidden:number;pinned:number;likes:number;dislikes:number;username:string;display_name:string;avatar_url:string;comment_name_mode:string;author_label:string;viewer_reaction:Reaction};
export type CommentTarget=Pick<CommentRow,'id'|'video_id'|'user_id'|'parent_id'>;
export type CommentInput={body:string;parentId?:string|null};
export type NewComment={id:string;videoId:string;userId:string;parentId:string|null;body:string;stamp:string};
export interface CommentTransaction {
  video(id:string,viewer:Viewer):EngagementVideo|null;
  list(videoId:string,viewerId:string):CommentRow[];
  target(id:string):CommentTarget|null;
  insert(comment:NewComment):void;
  read(id:string,viewerId:string):CommentRow;
  recipientCanView(video:EngagementVideo,userId:string):boolean;
  reaction(id:string,userId:string):{liked:boolean;disliked:boolean};
  setReaction(id:string,userId:string,reaction:Reaction,stamp:string):ReactionCounts;
}
export interface CommentRepository {
  transaction<T>(mode:'read'|'write',work:(tx:CommentTransaction)=>T):T;
}
