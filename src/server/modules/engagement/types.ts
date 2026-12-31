export type Reaction='like'|'dislike'|'none';
export type Viewer={id:string;role?:string}|null|undefined;
export type Actor={id:string;role?:string;username:string;display_name:string};
export type EngagementVideo={id:string;creator_id:string;title:string;status:string;visibility:string};
export type ReactionCounts={likes:number;dislikes:number};
export class EngagementError extends Error {
  constructor(public readonly status:400|404,message:string){super(message);}
}
export type Notify=(userId:string,type:string,message:string,options?:{actorId?:string|null;targetType?:string|null;targetId?:string|null;context?:Record<string,unknown>})=>void;
