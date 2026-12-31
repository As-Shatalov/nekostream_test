import {EngagementError,type Actor,type Notify} from '../engagement/types.ts';
import type {CollectionKind,CollectionRepository} from './collections-types.ts';
export function createCollectionService({collections,now,notify}:{collections:CollectionRepository;now:()=>string;notify:Notify}){
  return {
    toggle(kind:CollectionKind,id:string,actor:Actor){
      return collections.transaction(tx=>{
        const old=tx.exists(kind,actor.id,id);
        const available=tx.available(id,actor);
        if(!old&&!available)throw new EngagementError(404,'Видео не найдено');
        tx.change(kind,actor.id,id,!old,now());
        return {active:!old,favoritesCount:available?tx.favoriteCount(id):0};
      });
    },
    follow(id:string,actor:Actor){
      if(id===actor.id)throw new EngagementError(400,'Нельзя подписаться на себя');
      return collections.transaction(tx=>{
        if(!tx.creatorExists(id))throw new EngagementError(404,'Автор не найден');
        const old=tx.follows(actor.id,id);
        tx.changeFollow(actor.id,id,!old,now());
        if(!old)notify(id,'new_follower',actor.display_name+' (@'+actor.username+') подписался на вас.',{actorId:actor.id,targetType:'user',targetId:actor.id});
        return {following:!old,followers:tx.followers(id)};
      });
    }
  };
}
