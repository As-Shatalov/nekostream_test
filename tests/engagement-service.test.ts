import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {createNotificationRepository} from '../src/server/database/notifications.ts';
import {createCommentRepository} from '../src/server/modules/comments/repository.ts';
import {createCommentService} from '../src/server/modules/comments/service.ts';
import {createVideoReactionRepository} from '../src/server/modules/social/reaction-repository.ts';
import {createVideoReactionService} from '../src/server/modules/social/reaction-service.ts';
import {EngagementError} from '../src/server/modules/engagement/types.ts';
import {updateVideoRegionRule} from '../src/server/region-store.ts';

const stamp='2026-01-01T12:00:00.000Z';
const owner={id:'owner',username:'owner',display_name:'Owner',role:'user'};
const a={id:'a',username:'a',display_name:'Alice',role:'user'};
const b={id:'b',username:'b',display_name:'Bob',role:'user'};
const playback={enabled:true,region:'EU' as const,playbackEnabled:true};
const status=(n:number)=>(e:unknown)=>e instanceof EngagementError&&e.status===n;
function fixture(){
  const db=openDatabase(':memory:');initializeSchema(db);
  for(const u of [owner,a,b])db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run(u.id,u.id+'@example.test',u.username,u.display_name,'hash',stamp);
  for(const [id,visibility,state] of [['v','public','published'],['second','public','published'],['private','private','published'],['unlisted','unlisted','published'],['draft','public','draft'],['blocked','public','published']]){
    db.prepare('INSERT INTO videos(id,creator_id,title,video_url,visibility,status,published_at,created_at) VALUES (?,?,?,?,?,?,?,?)').run(id,owner.id,id,'/uploads/'+id+'.mp4',visibility,state,stamp,stamp);
  }
  updateVideoRegionRule(db,'blocked','EU','blocked','','admin');
  let at=stamp;
  const now=()=>at;
  const comments=createCommentService({comments:createCommentRepository(db,playback),now,uid:randomUUID,notify:createNotificationRepository(db).notify});
  const reactions=createVideoReactionService({reactions:createVideoReactionRepository(db,playback),now});
  return {db,comments,reactions,setTime(value:string){at=value;}};
}
test('comments preserve flat threads and notify the actual reply target and owner once',()=>{
  const f=fixture();
  try{
    const root=f.comments.create('v',a,{body:'  Root  '}).comment;
    const reply=f.comments.create('v',b,{body:'Reply',parentId:root.id}).comment;
    const nested=f.comments.create('v',owner,{body:'Nested',parentId:reply.id}).comment;
    assert.equal(root.body,'Root');
    assert.equal(reply.parent_id,root.id);assert.equal(nested.parent_id,root.id);
    assert.equal(f.comments.list('v',null).comments.length,3);
    assert.equal(f.db.prepare("SELECT comments_count FROM videos WHERE id='v'").get()?.comments_count,3);
    const notes=f.db.prepare('SELECT user_id,type FROM notifications ORDER BY user_id,type').all().map(row=>({...row}));
    assert.deepEqual(notes,[{user_id:'a',type:'comment_reply'},{user_id:'b',type:'comment_reply'},{user_id:'owner',type:'comment'},{user_id:'owner',type:'comment'}]);
    const owned=f.comments.create('second',owner,{body:'Owner comment'}).comment;
    f.comments.create('second',a,{body:'Reply to owner',parentId:owned.id});
    assert.equal(f.db.prepare("SELECT COUNT(*) c FROM notifications WHERE target_id='second'").get()?.c,1);
  }finally{f.db.close();}
});
test('comment access and video reactions enforce privacy, publication and regional playback',()=>{
  const f=fixture();
  try{
    for(const id of ['private','draft','blocked','missing']){
      assert.throws(()=>f.comments.list(id,a),status(404));
      assert.throws(()=>f.comments.create(id,a,{body:'No'}),status(404));
      assert.throws(()=>f.reactions.set(id,a,'like'),status(404));
    }
    assert.throws(()=>f.comments.create('draft',owner,{body:'No'}),status(404));
    assert.throws(()=>f.reactions.set('blocked',{...owner,role:'admin'},'like'),status(404));
    const privateComment=f.comments.create('private',owner,{body:'Private'}).comment;
    assert.throws(()=>f.comments.react(privateComment.id,a,'like'),status(404));
    assert.throws(()=>f.comments.toggleLike(privateComment.id,a),status(404));
    assert.equal(f.comments.list('private',owner).comments.length,1);
    assert.equal(f.comments.list('unlisted',null).comments.length,0);
    updateVideoRegionRule(f.db,'unlisted','EU','hidden','','admin');
    assert.equal(f.reactions.set('unlisted',a,'like').likes,1);
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM video_reactions').get()?.c,1);
  }finally{f.db.close();}
});
test('cross-video replies, hidden comments and hidden-root descendants are rejected',()=>{
  const f=fixture();
  try{
    const root=f.comments.create('v',a,{body:'Root'}).comment;
    const child=f.comments.create('v',b,{body:'Child',parentId:root.id}).comment;
    assert.throws(()=>f.comments.create('second',a,{body:'No',parentId:root.id}),status(400));
    assert.throws(()=>f.comments.create('v',a,{body:'\u0000'}),status(400));
    f.db.prepare('UPDATE comments SET hidden=1 WHERE id=?').run(root.id);
    assert.deepEqual(f.comments.list('v',null).comments,[]);
    for(const id of [root.id,child.id]){
      assert.throws(()=>f.comments.react(id,a,'like'),status(404));
      assert.throws(()=>f.comments.create('v',a,{body:'No',parentId:id}),status(400));
    }
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM comments').get()?.c,2);
  }finally{f.db.close();}
});
test('reply after video becomes private does not notify a former viewer',()=>{
  const f=fixture();
  try{
    const root=f.comments.create('v',a,{body:'Public root'}).comment;
    f.db.exec("UPDATE videos SET visibility='private' WHERE id='v'");
    f.comments.create('v',owner,{body:'Private reply',parentId:root.id});
    assert.equal(f.db.prepare("SELECT COUNT(*) c FROM notifications WHERE user_id='a'").get()?.c,0);
    assert.equal(f.comments.list('v',owner).comments.length,2);
  }finally{f.db.close();}
});
test('comment reactions are idempotent and legacy toggle remains compatible',()=>{
  const f=fixture();
  try{
    const id=f.comments.create('v',owner,{body:'Root'}).comment.id;
    assert.deepEqual(f.comments.react(id,a,'like'),{reaction:'like',likes:1,dislikes:0});
    f.setTime('2026-01-02T00:00:00Z');
    assert.deepEqual(f.comments.react(id,a,'like'),{reaction:'like',likes:1,dislikes:0});
    assert.equal(f.db.prepare('SELECT created_at FROM comment_likes').get()?.created_at,stamp);
    assert.deepEqual(f.comments.react(id,b,'like'),{reaction:'like',likes:2,dislikes:0});
    assert.deepEqual(f.comments.react(id,a,'dislike'),{reaction:'dislike',likes:1,dislikes:1});
    assert.deepEqual(f.comments.toggleLike(id,a),{liked:true,likes:2,dislikes:0});
    assert.deepEqual(f.comments.toggleLike(id,a),{liked:false,likes:1,dislikes:0});
    assert.deepEqual(f.comments.react(id,a,'none'),{reaction:'none',likes:1,dislikes:0});
    assert.equal(f.comments.list('v',b).comments[0].viewer_reaction,'like');
    assert.equal(f.comments.list('v',null).comments[0].viewer_reaction,'none');
  }finally{f.db.close();}
});
test('video reaction transitions are idempotent and preserve historical baseline counters',()=>{
  const f=fixture();
  try{
    f.db.exec("UPDATE videos SET likes=10,dislikes=3 WHERE id='v'");
    assert.equal(f.reactions.set('v',a,'like').likes,11);
    f.setTime('2026-01-02T00:00:00Z');
    assert.equal(f.reactions.set('v',a,'like').likes,11);
    assert.equal(f.db.prepare('SELECT created_at FROM video_reactions').get()?.created_at,stamp);
    assert.deepEqual(f.reactions.set('v',a,'dislike'),{reaction:'dislike',liked:false,disliked:true,likes:10,dislikes:4});
    assert.deepEqual(f.reactions.set('v',a,'none'),{reaction:'none',liked:false,disliked:false,likes:10,dislikes:3});
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM video_reactions').get()?.c,0);
  }finally{f.db.close();}
});
test('notification failure rolls back comment and counter including earlier notification',()=>{
  const f=fixture();
  try{
    const root=f.comments.create('v',a,{body:'Root'}).comment;
    f.db.exec("CREATE TRIGGER reject_owner_note BEFORE INSERT ON notifications WHEN NEW.user_id='owner' BEGIN SELECT RAISE(ABORT,'notification failure'); END");
    assert.throws(()=>f.comments.create('v',b,{body:'Reply',parentId:root.id}),/notification failure/);
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM comments').get()?.c,1);
    assert.equal(f.db.prepare("SELECT comments_count FROM videos WHERE id='v'").get()?.comments_count,1);
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM notifications').get()?.c,1);
    assert.equal(f.db.prepare("SELECT COUNT(*) c FROM notifications WHERE user_id='a'").get()?.c,0);
  }finally{f.db.close();}
});
test('reaction counter failure rolls back membership change for comments and videos',()=>{
  const f=fixture();
  try{
    const id=f.comments.create('v',owner,{body:'Root'}).comment.id;
    f.comments.react(id,a,'like');f.reactions.set('v',a,'like');
    f.db.exec("CREATE TRIGGER reject_comment_counts BEFORE UPDATE OF likes ON comments BEGIN SELECT RAISE(ABORT,'comment count failure'); END; CREATE TRIGGER reject_video_counts BEFORE UPDATE OF likes ON videos BEGIN SELECT RAISE(ABORT,'video count failure'); END");
    assert.throws(()=>f.comments.react(id,a,'dislike'),/comment count failure/);
    assert.throws(()=>f.reactions.set('v',a,'dislike'),/video count failure/);
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM comment_likes').get()?.c,1);
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM comment_dislikes').get()?.c,0);
    assert.equal(f.db.prepare('SELECT reaction FROM video_reactions').get()?.reaction,'like');
    assert.equal(f.db.prepare("SELECT likes FROM videos WHERE id='v'").get()?.likes,1);
  }finally{f.db.close();}
});
test('explicit reaction repairs duplicate like and dislike for the same viewer without negative counters',()=>{
  const f=fixture();
  try{
    const id=f.comments.create('v',owner,{body:'Root'}).comment.id;
    f.db.prepare('INSERT INTO comment_likes VALUES (?,?,?)').run(a.id,id,stamp);
    f.db.prepare('INSERT INTO comment_dislikes VALUES (?,?,?)').run(a.id,id,stamp);
    f.db.prepare('UPDATE comments SET likes=1,dislikes=0 WHERE id=?').run(id);
    assert.deepEqual(f.comments.react(id,a,'like'),{reaction:'like',likes:1,dislikes:0});
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM comment_dislikes').get()?.c,0);
  }finally{f.db.close();}
});
