import {cleanText} from '../../text.ts';
import {EngagementError,type Actor,type Viewer,type Reaction,type Notify} from '../engagement/types.ts';
import type {CommentInput,CommentRepository} from './types.ts';

export function createCommentService({comments,now,uid,notify}:{comments:CommentRepository;now:()=>string;uid:()=>string;notify:Notify}) {
  function react(id:string,actor:Actor,requested:Reaction|'toggle-like'){
    return comments.transaction('write',tx=>{
      const target=tx.target(id);
      if(!target||!tx.video(target.video_id,actor))throw new EngagementError(404,'Комментарий не найден');
      const reaction=requested==='toggle-like'?(tx.reaction(id,actor.id).liked?'none':'like'):requested;
      const counts=tx.setReaction(id,actor.id,reaction,now());
      return {reaction,...counts};
    });
  }
  return {
    list(videoId:string,viewer:Viewer){
      return comments.transaction('read',tx=>{
        if(!tx.video(videoId,viewer))throw new EngagementError(404,'Видео не найдено');
        return {comments:tx.list(videoId,viewer?.id??'')};
      });
    },
    create(videoId:string,actor:Actor,data:CommentInput){
      const body=cleanText(data.body,2000);
      if(!body)throw new EngagementError(400,'Комментарий не может быть пустым');
      return comments.transaction('write',tx=>{
        const video=tx.video(videoId,actor);
        if(!video)throw new EngagementError(404,'Видео не найдено');
        const reply=data.parentId?tx.target(data.parentId):null;
        if(data.parentId&&(!reply||reply.video_id!==videoId))throw new EngagementError(400,'Комментарий для ответа не найден');
        const id=uid();
        tx.insert({id,videoId,userId:actor.id,parentId:reply?(reply.parent_id||reply.id):null,body,stamp:now()});
        const opts={actorId:actor.id,targetType:'video',targetId:videoId,context:{commentBody:body}};
        const name=actor.display_name+' (@'+actor.username+')';
        // notify is a synchronous write to the same SQLite connection in production.
        // Never send content to recipients who no longer have playback access.
        if(reply&&reply.user_id!==actor.id&&tx.recipientCanView(video,reply.user_id))
          notify(reply.user_id,'comment_reply',name+' ответил на ваш комментарий.',opts);
        if(video.creator_id!==actor.id&&video.creator_id!==reply?.user_id&&tx.recipientCanView(video,video.creator_id))
          notify(video.creator_id,'comment',name+' оставил комментарий к «'+video.title+'».',opts);
        return {comment:tx.read(id,actor.id)};
      });
    },
    react(id:string,actor:Actor,reaction:Reaction){return react(id,actor,reaction);},
    toggleLike(id:string,actor:Actor){
      const {reaction,...counts}=react(id,actor,'toggle-like');
      return {liked:reaction==='like',...counts};
    }
  };
}
