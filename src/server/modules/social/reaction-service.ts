import {EngagementError,type Actor,type Reaction} from '../engagement/types.ts';
import type {VideoReactionRepository} from './reaction-repository.ts';
export function createVideoReactionService({reactions,now}:{reactions:VideoReactionRepository;now:()=>string}) {
  return {
    set(videoId:string,actor:Actor,reaction:Reaction){
      return reactions.transaction(tx=>{
        if(!tx.available(videoId,actor))throw new EngagementError(404,'Видео не найдено');
        const counts=tx.set(videoId,actor.id,reaction,now());
        return {reaction,liked:reaction==='like',disliked:reaction==='dislike',...counts};
      });
    }
  };
}
