import type {DatabaseSync} from 'node:sqlite';
import {inTransaction} from '../../database/transaction.ts';
import {canPlayVideo,type PlaybackConfig} from '../../video-playback-access.ts';
import {findEngagementVideo} from '../engagement/access.ts';
import type {ReactionCounts} from '../engagement/types.ts';
import type {CommentRepository,CommentTransaction,CommentRow,CommentTarget} from './types.ts';

const commentSelect=`
  SELECT c.*,u.username,u.display_name,u.avatar_url,u.comment_name_mode,
    CASE WHEN u.comment_name_mode='username' THEN '@' || u.username ELSE u.display_name END AS author_label,
    CASE WHEN cl.user_id IS NOT NULL THEN 'like' WHEN cd.user_id IS NOT NULL THEN 'dislike' ELSE 'none' END AS viewer_reaction
  FROM comments c JOIN users u ON u.id=c.user_id
  LEFT JOIN comment_likes cl ON cl.comment_id=c.id AND cl.user_id=?
  LEFT JOIN comment_dislikes cd ON cd.comment_id=c.id AND cd.user_id=?`;
// Existing threads are flat: a reply references a root. Suppress replies
// whose root was hidden or is invalid rather than exposing orphan threads.
const visible=`c.hidden=0 AND (c.parent_id IS NULL OR EXISTS(
  SELECT 1 FROM comments root WHERE root.id=c.parent_id AND root.video_id=c.video_id
    AND root.hidden=0 AND root.parent_id IS NULL))`;

export function createCommentRepository(db:DatabaseSync,playback:PlaybackConfig):CommentRepository {
  const tx:CommentTransaction={
    video:(id,viewer)=>findEngagementVideo(db,playback,id,viewer),
    list(videoId,viewerId){
      return db.prepare(commentSelect+` WHERE c.video_id=? AND ${visible} ORDER BY c.pinned DESC,(c.likes-c.dislikes) DESC,c.created_at DESC`).all(viewerId,viewerId,videoId) as CommentRow[];
    },
    target(id){
      return (db.prepare(`SELECT c.id,c.video_id,c.user_id,c.parent_id FROM comments c WHERE c.id=? AND ${visible}`).get(id) as CommentTarget|undefined)??null;
    },
    insert(comment){
      db.prepare('INSERT INTO comments(id,video_id,user_id,parent_id,body,created_at) VALUES (?,?,?,?,?,?)')
        .run(comment.id,comment.videoId,comment.userId,comment.parentId,comment.body,comment.stamp);
      db.prepare('UPDATE videos SET comments_count=comments_count+1 WHERE id=?').run(comment.videoId);
    },
    read(id,viewerId){
      const row=db.prepare(commentSelect+' WHERE c.id=?').get(viewerId,viewerId,id) as CommentRow|undefined;
      if(!row)throw new Error('Inserted comment not found');
      return row;
    },
    recipientCanView(video,userId){
      const recipient=db.prepare('SELECT id,role FROM users WHERE id=?').get(userId) as {id:string;role?:string}|undefined;
      return !!recipient&&canPlayVideo(db,playback,video,recipient);
    },
    reaction(id,userId){
      return {liked:!!db.prepare('SELECT 1 FROM comment_likes WHERE user_id=? AND comment_id=?').get(userId,id),
        disliked:!!db.prepare('SELECT 1 FROM comment_dislikes WHERE user_id=? AND comment_id=?').get(userId,id)};
    },
    setReaction(id,userId,reaction,stamp){
      let likesDelta=0,dislikesDelta=0;
      for(const [table,wanted] of [['comment_likes',reaction==='like'],['comment_dislikes',reaction==='dislike']] as const){
        const change=wanted
          ? Number(db.prepare(`INSERT OR IGNORE INTO ${table}(user_id,comment_id,created_at) VALUES (?,?,?)`).run(userId,id,stamp).changes)
          : -Number(db.prepare(`DELETE FROM ${table} WHERE user_id=? AND comment_id=?`).run(userId,id).changes);
        if(table==='comment_likes')likesDelta=change;else dislikesDelta=change;
      }
      if(likesDelta||dislikesDelta)db.prepare('UPDATE comments SET likes=MAX(0,likes+?),dislikes=MAX(0,dislikes+?) WHERE id=?').run(likesDelta,dislikesDelta,id);
      return db.prepare('SELECT likes,dislikes FROM comments WHERE id=?').get(id) as ReactionCounts;
    }
  };
  return {transaction:(mode,work)=>inTransaction(db,mode,()=>work(tx))};
}
