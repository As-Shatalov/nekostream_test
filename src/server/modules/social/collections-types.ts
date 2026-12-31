import type {Actor} from '../engagement/types.ts';
export type CollectionKind='favorite'|'watch-later';
export interface CollectionTransaction {
  exists(kind:CollectionKind,userId:string,videoId:string):boolean;
  available(videoId:string,actor:Actor):boolean;
  change(kind:CollectionKind,userId:string,videoId:string,active:boolean,stamp:string):void;
  favoriteCount(videoId:string):number;
  creatorExists(id:string):boolean;
  follows(userId:string,creatorId:string):boolean;
  changeFollow(userId:string,creatorId:string,active:boolean,stamp:string):void;
  followers(creatorId:string):number;
}
export interface CollectionRepository {transaction<T>(work:(tx:CollectionTransaction)=>T):T;}
