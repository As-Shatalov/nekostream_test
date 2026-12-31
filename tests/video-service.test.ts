import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import type { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/server/database/connection.ts';
import { initializeSchema } from '../src/server/database/migrations.ts';
import { createTagRepository } from '../src/server/database/tags.ts';
import { DEFAULT_RECOMMENDATIONS } from '../src/server/region-policy.ts';
import { updateRegionPolicy, updateVideoRegionRule } from '../src/server/region-store.ts';
import { createVideoRepository } from '../src/server/modules/videos/repository.ts';
import { createVideoService } from '../src/server/modules/videos/service.ts';
import { rankRecommendations } from '../src/server/modules/videos/recommendations.ts';
import { registerVideosRoutes } from '../src/server/modules/videos/routes.ts';
import type { Video,VideoRepository,VideoViewer } from '../src/server/modules/videos/types.ts';

const at=Date.parse('2026-01-01T12:00:00Z');
const stamp=new Date(at).toISOString();
const filters={q:'',tag:'',category:''};
const owner={id:'owner',role:'user'};
const staff={id:'viewer',role:'admin'};
const viewer={id:'viewer',role:'user',home_region:'RU',region_source:'verified_phone'};
const discovery={enabled:true,region:'EU' as const};
const playback={...discovery,playbackEnabled:true};

function addVideo(db:DatabaseSync,id:string,opts:{creator?:string;visibility?:string;status?:string;views?:number;category?:string;age?:number}={}){
  const time=new Date(at-(opts.age??1)*3600000).toISOString();
  db.prepare('INSERT INTO videos(id,creator_id,title,description,video_url,category,visibility,status,views,published_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(id,opts.creator??'owner','Fixture '+id,'description','/uploads/'+id+'.mp4',opts.category??'Art',opts.visibility??'public',opts.status??'published',opts.views??100,time,time);
}
function fixture(){
  const db=openDatabase(':memory:');initializeSchema(db);
  for(const id of ['owner','viewer','other'])db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run(id,id+'@example.test',id,'Creator '+id,'hash',stamp);
  const tags=createTagRepository(db);
  const repo=createVideoRepository(db,discovery,playback);
  const service=createVideoService({videos:repo,clock:()=>at});
  return {db,tags,repo,service};
}
const ids=(rows:Video[])=>rows.map(v=>v.id);

test('ranking matches the original formula, uses rounded scores and stable ties',()=>{
  const base={id:'a',creator_id:'owner',category:'Art',published_at:new Date(at-24*3600000).toISOString(),views:1000,likes:30,favorites_count:5,comments_count:10,tags:[]} as Video;
  const context={affinities:new Set(['Art']),followedCreators:new Set(['owner']),weights:{...DEFAULT_RECOMMENDATIONS}};
  const ranked=rankRecommendations([base,{...base,id:'b'}],context,at);
  const expected=Math.exp(-24/96)*2.2+Math.log10(1010)/3+(30+5*1.4+10*1.8)/1000+0.9+1.4;
  assert.equal(ranked[0].recommendation_score,Number(expected.toFixed(3)));
  assert.equal(ranked[0].why_recommended,'Автор из ваших подписок');
  assert.deepEqual(ids(ranked),['a','b']);
  assert.equal(Object.hasOwn(base,'recommendation_score'),false);
  assert.equal(rankRecommendations([base],{...context,followedCreators:new Set()},at)[0].why_recommended,'Вы часто смотрите Art');
  assert.equal(rankRecommendations([{...base,views:5001}],{...context,affinities:new Set(),followedCreators:new Set()},at)[0].why_recommended,'Популярно сейчас');
});

test('feed filters privacy and regional rules BEFORE the 80-candidate limit',async()=>{
  const {db,repo}=fixture();
  try{
    for(let i=0;i<85;i++)addVideo(db,'public-'+i,{age:i+10});
    for(let i=0;i<5;i++){
      addVideo(db,'hidden-'+i,{age:1});
      updateVideoRegionRule(db,'hidden-'+i,'EU','hidden','','admin');
    }
    addVideo(db,'private',{visibility:'private',age:1});
    addVideo(db,'unlisted',{visibility:'unlisted',age:1});
    addVideo(db,'draft',{status:'draft',age:1});
    addVideo(db,'global',{age:1});
    updateVideoRegionRule(db,'global','GLOBAL','blocked','','admin');
    addVideo(db,'ru-only-block',{age:1});
    updateVideoRegionRule(db,'ru-only-block','RU','blocked','','admin');
    const feed=await repo.feed(filters);
    assert.equal(feed.length,80);
    assert.deepEqual(ids(feed),['ru-only-block',...Array.from({length:79},(_,i)=>'public-'+i)]);
    assert.equal((await repo.top(stamp)).length,30);
    assert.ok(!(await repo.top(stamp)).some(v=>['private','unlisted','draft','global'].includes(v.id)||v.id.startsWith('hidden-')));
    const search=await repo.search('hidden-');
    assert.equal(search.videos.length,0);
    const off=createVideoRepository(db,{...discovery,enabled:false},{...playback,enabled:false,playbackEnabled:false});
    assert.ok(ids(await off.feed(filters)).includes('global'));
  }finally{db.close();}
});

test('batched tag hydration preserves fields, sort order and filters',async()=>{
  const {db,tags,repo}=fixture();
  try{
    addVideo(db,'one');addVideo(db,'two',{category:'Music'});
    tags.setVideoTags('one',['zebra','Alpha','pixel'],'user');
    tags.setVideoTags('two',['pixel'],'system');
    const feed=await repo.feed({...filters,tag:'PIXEL'});
    assert.equal(feed.length,2);
    for(const video of feed)assert.deepEqual(video.tags,tags.getVideoTags(video.id).map(tag=>({...tag})));
    assert.deepEqual(ids(await repo.feed({...filters,category:'Music'})),['two']);
    assert.deepEqual(ids(await repo.feed({...filters,q:'Creator owner',tag:'Alpha'})),['one']);
    assert.deepEqual(ids(await repo.feed({...filters,q:"' OR 1=1 --"})),[]);
    assert.deepEqual(ids((await repo.search('Alpha')).videos),['one']);
    assert.deepEqual(await repo.feed({...filters,tag:'unknown'}),[]);
  }finally{db.close();}
});

test('recommendation weights use verified account region independently of access region',async()=>{
  const {db,service,repo}=fixture();
  try{
    addVideo(db,'followed',{creator:'owner',age:2});addVideo(db,'other-video',{creator:'other',age:2,category:'Music'});
    db.prepare('INSERT INTO follows VALUES (?,?,?)').run('viewer','owner',stamp);
    db.prepare('INSERT INTO history VALUES (?,?,?,?)').run('viewer','followed',60,stamp);
    updateRegionPolicy(db,'GLOBAL',{recommendationOverride:{followBonus:0,affinityBonus:0}},'admin');
    updateRegionPolicy(db,'RU',{recommendationOverride:{followBonus:7}},'admin');
    updateRegionPolicy(db,'EU',{recommendationOverride:{followBonus:2}},'admin');
    const ru=await service.feed({...filters,sort:'recommended'},viewer);
    const global=await service.feed({...filters,sort:'recommended'},{...viewer,region_source:'unverified'});
    assert.equal(ru.videos[0].id,'followed');
    const find=(r:typeof ru)=>r.videos.find(v=>v.id==='followed') as Video&{recommendation_score:number};
    assert.equal(Number((find(ru).recommendation_score-find(global).recommendation_score).toFixed(3)),7);
    assert.equal((await repo.personalization('viewer','EU')).weights.followBonus,2);
    updateVideoRegionRule(db,'followed','EU','blocked','','admin');
    assert.deepEqual(ids((await service.feed({...filters,sort:'recommended'},viewer)).videos),['other-video']);
  }finally{db.close();}
});

test('direct access matches media policy, with related results, variants and viewer flags',async()=>{
  const {db,repo}=fixture();
  try{
    addVideo(db,'public');addVideo(db,'hidden');addVideo(db,'private',{visibility:'private'});
    addVideo(db,'unlisted',{visibility:'unlisted'});addVideo(db,'draft',{status:'draft'});addVideo(db,'blocked');
    updateVideoRegionRule(db,'hidden','EU','hidden','','admin');
    updateVideoRegionRule(db,'blocked','GLOBAL','blocked','','admin');
    assert.equal(await repo.detail('missing',owner),null);
    assert.equal(await repo.detail('private',null),null);
    assert.equal(await repo.detail('private',viewer),null);
    assert.ok(await repo.detail('private',owner));
    assert.ok(await repo.detail('private',staff));
    assert.equal(await repo.detail('draft',null),null);
    assert.ok(await repo.detail('unlisted',null));
    assert.ok(await repo.detail('hidden',null));
    for(const who of [null,owner,staff])assert.equal(await repo.detail('blocked',who),null);
    db.prepare('INSERT INTO video_reactions VALUES (?,?,?,?)').run('viewer','public','like',stamp);
    db.prepare('INSERT INTO favorites VALUES (?,?,?)').run('viewer','public',stamp);
    db.prepare('INSERT INTO watch_later VALUES (?,?,?)').run('viewer','public',stamp);
    db.prepare('INSERT INTO follows VALUES (?,?,?)').run('viewer','owner',stamp);
    for(const h of [360,720])db.prepare('INSERT INTO video_variants(id,video_id,height,width,url,created_at) VALUES (?,?,?,?,?,?)').run('variant'+h,'public',h,h*2,'/media/public/'+h+'p/index.m3u8',stamp);
    const detail=await repo.detail('public',viewer);
    assert.ok(detail);
    assert.deepEqual(detail.viewer,{liked:true,disliked:false,favorite:true,watchLater:true,following:true});
    assert.deepEqual(detail.variants.map(v=>v.height),[720,360]);
    assert.deepEqual(detail.related,[]);
    const disabled=createVideoRepository(db,discovery,{...playback,playbackEnabled:false});
    assert.ok(await disabled.detail('blocked',null));
  }finally{db.close();}
});

test('latest/top sorts and credited trend time windows remain distinct',async()=>{
  const {db,service}=fixture();
  try{
    addVideo(db,'fresh',{age:1,views:5});addVideo(db,'older',{age:2,views:10});addVideo(db,'trend',{age:3,views:1});
    db.prepare('INSERT INTO video_views(id,video_id,session_id,created_at,counted,counted_at) VALUES (?,?,?,?,1,?)').run('view','trend','session',new Date(at-48*3600000).toISOString(),new Date(at-48*3600000).toISOString());
    db.prepare('INSERT INTO video_views(id,video_id,session_id,created_at) VALUES (?,?,?,?)').run('uncredited','fresh','uncredited',stamp);
    assert.deepEqual(ids((await service.feed({...filters,sort:'latest'},null)).videos),['fresh','older','trend']);
    assert.deepEqual(ids((await service.feed({...filters,sort:'top'},null)).videos),['older','fresh','trend']);
    assert.deepEqual(ids((await service.top('24h')).videos),['older','fresh','trend']);
    assert.deepEqual(ids((await service.top('7d')).videos),['trend','older','fresh']);
    assert.deepEqual(ids((await service.top('unknown')).videos),['trend','older','fresh']);
  }finally{db.close();}
});

test('service works without SQLite and skips personalization for non-recommended sorts',async()=>{
  const calls:string[]=[];
  const repo:VideoRepository={
    async feed(){return [];},async top(since){calls.push(since);return [];},
    async search(){return {videos:[],creators:[],tags:[]};},async detail(){return null;},
    async personalization(id,region){calls.push(String(id)+':'+region);return {affinities:new Set(),followedCreators:new Set(),weights:{...DEFAULT_RECOMMENDATIONS}};}
  };
  const service=createVideoService({videos:repo,clock:()=>at});
  await service.feed({...filters,sort:'latest'},viewer);
  await service.feed({...filters,sort:'top'},viewer);
  assert.deepEqual(calls,[]);
  await service.feed({...filters,sort:'recommended'},viewer);
  await service.feed({...filters,sort:'unknown'},null);
  await service.top('24h');
  assert.deepEqual(calls,['viewer:RU','undefined:GLOBAL',new Date(at-86400000).toISOString()]);
});

test('HTTP endpoints preserve route precedence, response shapes and private no-store',async()=>{
  const {db,service}=fixture();
  const app=express();
  registerVideosRoutes(app,{videoService:service,optionalUser:async(req)=>req.get('Authorization')==='owner'?owner:null});
  const server=app.listen(0,'127.0.0.1');
  try{
    await once(server,'listening');
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const base='http://127.0.0.1:'+address.port;
    const call=(path:string,auth='')=>fetch(base+path,{headers:{Connection:'close',Authorization:auth,'X-Region':'RU'}});
    addVideo(db,'visible');addVideo(db,'private',{visibility:'private'});addVideo(db,'regional');
    updateVideoRegionRule(db,'regional','EU','blocked','','admin');
    const feed=await call('/api/videos');assert.equal(feed.status,200);assert.deepEqual(ids((await feed.json()).videos),['visible']);
    assert.equal((await call('/api/videos/top')).status,200);
    assert.deepEqual(ids((await (await call('/api/search?q=Fixture')).json()).videos),['visible']);
    const denied=await call('/api/videos/private');assert.equal(denied.status,404);assert.equal(denied.headers.get('cache-control'),'private, no-store');
    const allowed=await call('/api/videos/private','owner');assert.equal(allowed.status,200);assert.equal(allowed.headers.get('cache-control'),'private, no-store');
    assert.equal((await allowed.json()).video.id,'private');
    assert.equal((await call('/api/videos/regional','owner')).status,404);
  }finally{await new Promise<void>(ok=>server.close(()=>ok()));db.close();}
});

test('tag hydration performs one batch query for a full feed and none for an empty feed',async()=>{
  const {db,tags}=fixture();
  try{
    for(let i=0;i<80;i++){addVideo(db,'batch-'+i,{age:i+1});tags.setVideoTags('batch-'+i,['pixel'],'user');}
    let queries=0;
    const observed=new Proxy(db,{
      get(target,key){
        if(key==='prepare')return (sql:string)=>{
          if(sql.includes('SELECT vt.video_id,t.id,t.name,t.slug,vt.source'))queries++;
          return target.prepare(sql);
        };
        const value=Reflect.get(target,key,target);
        return typeof value==='function'?value.bind(target):value;
      }
    });
    const repo=createVideoRepository(observed,discovery,playback);
    const feed=await repo.feed(filters);
    assert.equal(feed.length,80);
    assert.ok(feed.every(video=>video.tags.length===1));
    assert.equal(queries,1);
    assert.deepEqual(await repo.feed({...filters,category:'missing'}),[]);
    assert.equal(queries,1);
  }finally{db.close();}
});
