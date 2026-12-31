import type {DatabaseSync} from 'node:sqlite';
import {inTransaction} from '../../database/transaction.ts';
import type {PlaybackConfig} from '../../video-playback-access.ts';
import {findEngagementVideo} from '../engagement/access.ts';
import type {Reaction,ReactionCounts,Viewer} from '../engagement/types.ts';

export interface VideoReactionTransaction {
  available(videoId:string,viewer:Viewer):boolean;
  set(videoId:string,userId:string,reaction:Reaction,stamp:string):ReactionCounts;
}
export interface VideoReactionRepository {transaction<T>(work:(tx:VideoReactionTransaction)=>T):T;}
export function createVideoReactionRepository(db:DatabaseSync,playback:PlaybackConfig):VideoReactionRepository {
  const tx:VideoReactionTransaction={
    available:(id,viewer)=>!!findEngagementVideo(db,playback,id,viewer),
    set(id,userId,reaction,stamp){
      const previous=db.prepare('SELECT reaction FROM video_reactions WHERE user_id=? AND video_id=?').get(userId,id)?.reaction??'none';
      if(previous!==reaction){
        if(reaction==='none')db.prepare('DELETE FROM video_reactions WHERE user_id=? AND video_id=?').run(userId,id);
        else db.prepare(`INSERT INTO video_reactions(user_id,video_id,reaction,created_at) VALUES (?,?,?,?)
          ON CONFLICT(user_id,video_id) DO UPDATE SET reaction=excluded.reaction,created_at=excluded.created_at`).run(userId,id,reaction,stamp);
        const delta=(kind:string)=>Number(reaction===kind)-Number(previous===kind);
        db.prepare('UPDATE videos SET likes=MAX(0,likes+?),dislikes=MAX(0,dislikes+?) WHERE id=?').run(delta('like'),delta('dislike'),id);
      }
      return db.prepare('SELECT likes,dislikes FROM videos WHERE id=?').get(id) as ReactionCounts;
    }
  };
  return {transaction:work=>inTransaction(db,'write',()=>work(tx))};
}
