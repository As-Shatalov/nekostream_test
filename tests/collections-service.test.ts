import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {createNotificationRepository} from '../src/server/database/notifications.ts';
import {createCollectionRepository} from '../src/server/modules/social/collections-repository.ts';
import {createCollectionService} from '../src/server/modules/social/collections-service.ts';
import {createLibraryRepository} from '../src/server/modules/library/repository.ts';
import {createLibraryService} from '../src/server/modules/library/service.ts';
import {createPlaylistRepository} from '../src/server/modules/playlists/repository.ts';
import {createPlaylistService} from '../src/server/modules/playlists/service.ts';
import {playlistCreateSchema,playlistPatchSchema} from '../src/server/modules/playlists/validation.ts';
import {updateVideoRegionRule} from '../src/server/region-store.ts';
import {EngagementError} from '../src/server/modules/engagement/types.ts';
import type {VideoRow} from '../src/server/modules/videos/types.ts';

const stamp='2026-01-01T12:00:00.000Z';
const owner={id:'owner',username:'owner',display_name:'Owner',role:'user'};
const viewer={id:'viewer',username:'viewer',display_name:'Viewer',role:'user'};
const staff={...viewer,role:'admin'};
const playback={enabled:true,region:'EU' as const,playbackEnabled:true};
const status=(n:number)=>(e:unknown)=>e instanceof EngagementError&&e.status===n;
function fixture(){
  const db=openDatabase(':memory:');initializeSchema(db);
  for(const u of [owner,viewer])db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run(u.id,u.id+'@example.test',u.username,u.display_name,'hash',stamp);
  for(const [id,visibility,state] of [['public','public','published'],['second','public','published'],['private','private','published'],['unlisted','unlisted','published'],['draft','public','draft'],['blocked','public','published'],['hidden','public','published']]){
    db.prepare('INSERT INTO videos(id,creator_id,title,video_url,thumbnail_url,visibility,status,published_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(id,owner.id,id,'/uploads/'+id+'.mp4','/uploads/'+id+'.jpg',visibility,state,stamp,stamp);
  }
  updateVideoRegionRule(db,'blocked','EU','blocked','','admin');
  updateVideoRegionRule(db,'hidden','EU','hidden','','admin');
  let at=stamp;
  const now=()=>at;
  const hydrate=(rows:VideoRow[])=>rows.map(row=>({...row,tags:[]}));
  const collections=createCollectionService({collections:createCollectionRepository(db,playback),now,notify:createNotificationRepository(db).notify});
  const library=createLibraryService(createLibraryRepository(db,playback,hydrate));
  const playlists=createPlaylistService({playlists:createPlaylistRepository(db,playback,hydrate),now,uid:randomUUID});
  const create=(user=owner,visibility:'public'|'private'|'unlisted'='public')=>playlists.create(user,{title:'Collection',description:'',visibility}).playlist;
  return {db,collections,library,playlists,create,setTime(value:string){at=value;}};
}
test('collection additions require published playback access, removals do not leak counters',()=>{
  const f=fixture();try{
    for(const id of ['private','draft','blocked','missing'])assert.throws(()=>f.collections.toggle('favorite',id,viewer),status(404));
    assert.deepEqual(f.collections.toggle('favorite','public',viewer),{active:true,favoritesCount:1});
    f.db.exec("UPDATE videos SET visibility='private' WHERE id='public'");
    assert.deepEqual(f.collections.toggle('favorite','public',viewer),{active:false,favoritesCount:0});
    assert.equal(f.db.prepare("SELECT favorites_count FROM videos WHERE id='public'").get()?.favorites_count,0);
    assert.deepEqual(f.collections.toggle('watch-later','hidden',viewer),{active:true,favoritesCount:0});
    assert.equal(f.collections.toggle('watch-later','hidden',viewer).active,false);
    assert.equal(f.collections.toggle('favorite','private',owner).active,true);
    assert.throws(()=>f.collections.toggle('favorite','blocked',staff),status(404));
  }finally{f.db.close();}
});
test('favorite writes and counters roll back together',()=>{
  const f=fixture();try{
    f.db.exec("CREATE TRIGGER reject_favorite BEFORE UPDATE OF favorites_count ON videos BEGIN SELECT RAISE(ABORT,'favorite failure'); END");
    assert.throws(()=>f.collections.toggle('favorite','public',viewer),/favorite failure/);
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM favorites').get()?.c,0);
    assert.equal(f.db.prepare("SELECT favorites_count FROM videos WHERE id='public'").get()?.favorites_count,0);
  }finally{f.db.close();}
});
test('follow state, notification and self/missing creator validation',()=>{
  const f=fixture();try{
    assert.throws(()=>f.collections.follow(viewer.id,viewer),status(400));
    assert.throws(()=>f.collections.follow('missing',viewer),status(404));
    assert.deepEqual(f.collections.follow(owner.id,viewer),{following:true,followers:1});
    assert.equal(f.library.following(viewer).creators[0].id,owner.id);
    assert.equal(f.db.prepare("SELECT COUNT(*) c FROM notifications WHERE type='new_follower'").get()?.c,1);
    assert.deepEqual(f.collections.follow(owner.id,viewer),{following:false,followers:0});
    f.db.exec("CREATE TRIGGER reject_note BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT,'follow failure'); END");
    assert.throws(()=>f.collections.follow(owner.id,viewer),/follow failure/);
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM follows').get()?.c,0);
  }finally{f.db.close();}
});
test('library and summary hide revoked and blocked video data without deleting saved rows',()=>{
  const f=fixture();try{
    for(const id of ['public','private','hidden','blocked','draft','unlisted']){
      f.db.prepare('INSERT INTO favorites VALUES (?,?,?)').run(viewer.id,id,stamp);
      f.db.prepare('INSERT INTO watch_later VALUES (?,?,?)').run(viewer.id,id,stamp);
      f.db.prepare('INSERT INTO history VALUES (?,?,?,?)').run(viewer.id,id,5,stamp);
    }
    for(const kind of ['favorites','watch_later','history'] as const){
      assert.deepEqual(f.library.videos(kind,viewer).videos.map(v=>v.id).sort(),['hidden','public','unlisted']);
      assert.ok(!f.library.videos(kind,staff).videos.some(v=>v.id==='blocked'));
    }
    const before=f.library.summary(viewer).counts;
    assert.equal(before.favorites,3);assert.equal(before.watchLater,3);assert.equal(before.history,3);
    f.db.exec("UPDATE videos SET visibility='private' WHERE id='public'");
    assert.equal(f.library.summary(viewer).counts.history,2);
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM history').get()?.c,6);
    f.db.exec("UPDATE videos SET visibility='public' WHERE id='public'");
    assert.equal(f.library.summary(viewer).counts.history,3);
  }finally{f.db.close();}
});
test('playlist creation and edits require owner and a nonempty normalized title',()=>{
  const f=fixture();try{
    assert.deepEqual(playlistCreateSchema.parse({title:'Name'}),{title:'Name',description:'',visibility:'private'});
    assert.throws(()=>playlistPatchSchema.parse({visibility:'bad'}));
    assert.throws(()=>f.playlists.create(owner,{title:'   ',description:'',visibility:'public'}),status(400));
    const list=f.create(owner,'private');
    assert.throws(()=>f.playlists.detail(list.id,null),status(404));
    assert.throws(()=>f.playlists.detail(list.id,staff),status(404));
    assert.throws(()=>f.playlists.update(list.id,viewer,{title:'No'}),status(404));
    assert.throws(()=>f.playlists.remove(list.id,viewer),status(404));
    assert.equal(f.playlists.update(list.id,owner,{title:'  New Name  '}).playlist.title,'New Name');
    assert.equal(f.playlists.detail(list.id,owner).playlist.title,'New Name');
    assert.deepEqual(f.playlists.remove(list.id,owner),{ok:true});
    assert.throws(()=>f.playlists.detail(list.id,owner),status(404));
  }finally{f.db.close();}
});
test('playlist items preserve order and visibility; stale membership can be removed',()=>{
  const f=fixture();try{
    const list=f.create(viewer);
    for(const id of ['private','draft','hidden','blocked','missing'])assert.throws(()=>f.playlists.toggleItem(list.id,id,viewer),status(404));
    for(const id of ['public','second','unlisted'])assert.equal(f.playlists.toggleItem(list.id,id,viewer).active,true);
    assert.deepEqual(f.playlists.detail(list.id,null).videos.map(v=>v.id),['public','second','unlisted']);
    f.db.exec("UPDATE videos SET visibility='private' WHERE id='public'");
    assert.deepEqual(f.playlists.detail(list.id,viewer).videos.map(v=>v.id),['second','unlisted']);
    const summary=f.playlists.list(viewer,'public').playlists[0];
    assert.equal(summary.item_count,2);assert.equal(summary.cover_url,'/uploads/second.jpg');assert.equal(summary.contains_video,1);
    assert.throws(()=>f.playlists.toggleItem(list.id,'second',owner),status(404));
    assert.deepEqual(f.playlists.toggleItem(list.id,'public',viewer),{active:false});
    assert.equal(f.playlists.list(viewer,'public').playlists[0].contains_video,0);
    f.db.exec("UPDATE videos SET visibility='public' WHERE id='public'");
    f.playlists.toggleItem(list.id,'public',viewer);
    assert.deepEqual(f.playlists.detail(list.id,null).videos.map(v=>v.id),['second','unlisted','public']);
  }finally{f.db.close();}
});
test('playlist timestamp failure rolls back item insertion and removal',()=>{
  const f=fixture();try{
    const list=f.create();
    f.playlists.toggleItem(list.id,'public',owner);
    f.db.exec("CREATE TRIGGER reject_playlist BEFORE UPDATE ON playlists BEGIN SELECT RAISE(ABORT,'playlist failure'); END");
    assert.throws(()=>f.playlists.toggleItem(list.id,'second',owner),/playlist failure/);
    assert.throws(()=>f.playlists.toggleItem(list.id,'public',owner),/playlist failure/);
    assert.deepEqual(f.playlists.detail(list.id,owner).videos.map(v=>v.id),['public']);
  }finally{f.db.close();}
});
test('creator public collections never expose private or region-restricted rows or covers',()=>{
  const f=fixture();try{
    const list=f.create(owner,'public'),privateList=f.create(owner,'private');
    for(const id of ['private','public','unlisted'])f.playlists.toggleItem(list.id,id,owner);
    f.playlists.toggleItem(privateList.id,'private',owner);
    f.db.prepare('INSERT INTO playlist_items VALUES (?,?,?,?)').run(list.id,'blocked',-1,stamp);
    const creator=f.playlists.creator(owner.username,null);
    assert.deepEqual(creator.videos.map(v=>v.id).sort(),['public','second']);
    assert.equal(creator.playlists.length,1);
    assert.equal(creator.playlists[0].item_count,2);
    assert.equal(creator.playlists[0].cover_url,'/uploads/public.jpg');
    assert.equal(creator.viewer.following,false);
    f.collections.follow(owner.id,viewer);
    assert.equal(f.playlists.creator(owner.username,viewer).viewer.following,true);
    assert.equal(f.playlists.creator(owner.username,owner).viewer.isOwner,true);
  }finally{f.db.close();}
});
