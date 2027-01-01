import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {DEFAULT_RECOMMENDATIONS} from '../src/server/region-policy.ts';
import {updateVideoRegionRule} from '../src/server/region-store.ts';
import {createVideoRepository} from '../src/server/modules/videos/repository.ts';
import {createVideoService} from '../src/server/modules/videos/service.ts';
import {rankRecommendations,previewWatchQualityAdjustment} from '../src/server/modules/videos/recommendations.ts';
import {createExposureSigner} from '../src/server/modules/analytics/recommendation-exposure.ts';
import {createExperimentStore} from '../src/server/modules/videos/experiment-store.ts';
import {buildRecommendationSnapshot,MAX_SNAPSHOT_ROWS,SNAPSHOT_TTL_MS} from '../src/server/modules/analytics/recommendation-snapshot.ts';
import {createRecommendationIntegration,experimentBucket,RefreshCooldownError,recommendationSettingsSchema} from '../src/server/modules/analytics/recommendation-integration.ts';

const stamp='2026-03-01T10:00:00.000Z',at=Date.parse(stamp)+1;
const config={enabled:true,region:'EU' as const};
const filters={q:'',tag:'',category:'',sort:'recommended'};
const context={affinities:new Set<string>(),followedCreators:new Set<string>(),weights:{...DEFAULT_RECOMMENDATIONS}};
function fixture(){
  const db=openDatabase(':memory:');initializeSchema(db);
  for(const id of ['owner','a','b','c','d','e'])db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run(id,id+'@example.test',id,id,'hash',stamp);
  function video(id:string,owner:string,seconds:number,n=20,visibility='public'){
    db.prepare('INSERT INTO videos(id,creator_id,title,video_url,category,visibility,status,duration_seconds,published_at,created_at) VALUES (?,?,?,?,?,?,\'published\',?,?,?)').run(id,owner,id,'/uploads/'+id+'.mp4','Art',visibility,100,stamp,stamp);
    const add=db.prepare('INSERT INTO video_views(id,video_id,session_id,viewer_key,created_at,counted,counted_at,watch_seconds) VALUES (?,?,?,?,?,1,?,?)');
    for(let i=0;i<n;i++)add.run(id+'-'+i,id,id+'-'+i,'viewer'+i,stamp,stamp,seconds);
  }
  video('target','owner',100);
  for(let i=0;i<10;i++)video('peer'+i,['a','b','c','d','e'][i%5],10);
  let now=at;
  const store=createExperimentStore(db,()=>{});
  const integration=createRecommendationIntegration(db,config,()=>now,store);
  const repo=createVideoRepository(db,config,{...config,playbackEnabled:true});
  const service=createVideoService({videos:repo,clock:()=>now,recommendations:integration});
  return {db,video,integration,repo,service,store,setTime:(time:number)=>{now=time;}};
}
test('snapshot uses independent comparable public peers and minimum samples',()=>{
  const f=fixture();try{
    f.video('private','a',100,20,'private');
    f.video('small','a',100,19);
    f.video('same-author','owner',100);
    f.video('hidden','a',100);updateVideoRegionRule(f.db,'hidden','EU','hidden','','admin');
    const snapshot=buildRecommendationSnapshot(f.db,config,at);
    assert.equal(snapshot.status,'ready');
    const feature=snapshot.features.get('target')!;
    assert.ok(previewWatchQualityAdjustment(feature.sample,feature.reference)>0);
    for(const id of ['private','hidden','small'])assert.equal(snapshot.features.has(id),false);
    f.db.exec("UPDATE videos SET visibility='private' WHERE id='peer0'");
    assert.equal(buildRecommendationSnapshot(f.db,config,at).features.has('target'),false);
  }finally{f.db.close();}
});
test('legacy and shadow return identical feed; stable bounded experiment changes eligible score',async()=>{
  const f=fixture();try{
    const rows=await f.repo.feed(filters);
    const legacy=rankRecommendations(rows,context,at);
    assert.deepEqual((await f.service.feed(filters,null)).videos,legacy);
    f.integration.refresh();
    f.integration.update({mode:'shadow',weight:1,experimentPercent:10},()=>{});
    assert.deepEqual((await f.service.feed(filters,null)).videos,legacy);
    assert.equal(f.integration.status().diagnostics.evaluated,0);
    f.store.update('GLOBAL',0,{mode:'preview',absoluteWeight:.5,maxAdjustment:.25},'admin');
    assert.deepEqual((await f.service.feed(filters,null)).videos,legacy);
    assert.equal(f.integration.status().diagnostics.evaluated,1);
    f.integration.update({mode:'experimental',weight:1,experimentPercent:10},()=>{});
    const id=Array.from({length:1000},(_,i)=>'account'+i).find(id=>experimentBucket(id)<10)!;
    const out=await f.service.feed(filters,{id});
    assert.ok(Number(out.videos.find(v=>v.id==='target')!.recommendation_score)>Number(legacy.find(v=>v.id==='target')!.recommendation_score));
    assert.deepEqual((await f.service.feed(filters,{id})).videos,out.videos);
    assert.deepEqual((await f.service.feed(filters,null)).videos,legacy);
    f.store.update('EU',0,{mode:'off',absoluteWeight:.5,maxAdjustment:.25},'admin');
    assert.deepEqual((await f.service.feed(filters,{id,home_region:'EU',region_source:'verified_phone'})).videos,legacy);
    f.store.update('GLOBAL',1,{mode:'preview',absoluteWeight:.5,maxAdjustment:0},'admin');
    assert.deepEqual((await f.service.feed(filters,{id})).videos,legacy);
    f.store.update('GLOBAL',2,{mode:'off',absoluteWeight:.5,maxAdjustment:.25},'admin');
    assert.deepEqual((await f.service.feed(filters,{id})).videos,legacy);
    f.integration.update({mode:'legacy',weight:0,experimentPercent:0},()=>{});
    assert.deepEqual((await f.service.feed(filters,{id})).videos,legacy);
  }finally{f.db.close();}
});
test('expiry, refresh throttle, metadata changes, persistent policy without snapshot and regional separation',async()=>{
  const f=fixture();try{
    f.integration.refresh();
    assert.throws(()=>f.integration.refresh(),RefreshCooldownError);
    f.store.update('GLOBAL',0,{mode:'preview',absoluteWeight:.5,maxAdjustment:.25},'admin');
    f.integration.update({mode:'experimental',weight:1,experimentPercent:10},()=>{});
    const id=Array.from({length:1000},(_,i)=>'account'+i).find(id=>experimentBucket(id)<10)!;
    const restarted=createRecommendationIntegration(f.db,config,()=>at);
    assert.equal(restarted.status().settings.mode,'experimental');
    assert.equal(restarted.status().snapshot.status,'missing');
    assert.equal(createRecommendationIntegration(f.db,{...config,region:'RU'},()=>at).status().settings.mode,'legacy');
    f.db.exec("UPDATE videos SET duration_seconds=200 WHERE id='target'");
    const rows=await f.repo.feed(filters);
    assert.deepEqual(f.integration.rank(rows,context,{id},at),rankRecommendations(rows,context,at));
    f.setTime(at+SNAPSHOT_TTL_MS);
    assert.equal(f.integration.status().snapshot.status,'stale');
    assert.deepEqual(f.integration.rank(rows,context,{id},at+SNAPSHOT_TTL_MS),rankRecommendations(rows,context,at+SNAPSHOT_TTL_MS));
  }finally{f.db.close();}
});
test('budget refuses oversized cohort and failed audit rolls back settings',()=>{
  const f=fixture();try{
    f.video('large','owner',100,MAX_SNAPSHOT_ROWS);
    assert.equal(f.integration.refresh().snapshot.status,'budget');
    assert.throws(()=>f.integration.update({mode:'shadow',weight:1,experimentPercent:0},()=>{throw Error('audit failed');}));
    assert.equal(f.integration.status().settings.mode,'legacy');
    for(const value of [{mode:'active',weight:1,experimentPercent:10},{mode:'shadow',weight:2,experimentPercent:10},{mode:'experimental',weight:1,experimentPercent:11},{mode:'legacy',weight:1,experimentPercent:0,unknown:true}])
      assert.equal(recommendationSettingsSchema.safeParse(value).success,false);
  }finally{f.db.close();}
});

test('automatic refresh is opt-in, gated by profiles and FFmpeg, shares cooldown and persists settings',()=>{
  const f=fixture();try{
    assert.equal(f.integration.autoRefreshTick(),'disabled');
    assert.equal(f.integration.status().automatic.running,false);
    f.integration.update({mode:'shadow',weight:1,experimentPercent:0,autoRefresh:true},()=>{});
    assert.equal(f.integration.autoRefreshTick(),'disabled');
    f.store.update('GLOBAL',0,{mode:'preview',absoluteWeight:.5,maxAdjustment:.25},'admin');
    f.db.prepare("INSERT INTO processing_jobs(id,video_id,creator_id,status,queued_at) VALUES (?,?,?,'queued',?)").run('job','target','owner',stamp);
    assert.equal(f.integration.autoRefreshTick(),'processing');
    assert.equal(f.integration.status().snapshot.status,'missing');
    f.db.exec("UPDATE processing_jobs SET status='completed' WHERE id='job'");
    const tick=f.integration.autoRefreshTick();
    assert.ok(tick==='refreshed'||tick==='backoff');
    const status=f.integration.status();
    assert.equal(status.snapshot.status,'ready');
    assert.equal(status.automatic.lastSource,'automatic');
    assert.ok(status.automatic.lastDurationMs!==null);
    assert.throws(()=>f.integration.refresh(),RefreshCooldownError);
    assert.ok(['waiting','backoff'].includes(f.integration.autoRefreshTick()));
    const restarted=createRecommendationIntegration(f.db,config,()=>at);
    assert.equal(restarted.status().settings.autoRefresh,true);
    f.integration.update({mode:'shadow',weight:.5,experimentPercent:0},()=>{});
    assert.equal(f.integration.status().settings.autoRefresh,true);
    f.integration.update({mode:'legacy',weight:0,experimentPercent:0},()=>{});
    assert.equal(f.integration.status().settings.autoRefresh,false);
    assert.equal(f.integration.autoRefreshTick(),'disabled');
  }finally{f.db.close();}
});
test('automatic budget refusal backs off; manual refresh remains an explicit override',()=>{
  const f=fixture();try{
    f.store.update('GLOBAL',0,{mode:'preview',absoluteWeight:.5,maxAdjustment:.25},'admin');
    f.integration.update({mode:'shadow',weight:1,experimentPercent:0,autoRefresh:true},()=>{});
    f.video('large','owner',100,MAX_SNAPSHOT_ROWS);
    assert.equal(f.integration.autoRefreshTick(),'backoff');
    assert.equal(f.integration.status().snapshot.status,'budget');
    f.setTime(at+10*60_000);
    assert.equal(f.integration.autoRefreshTick(),'backoff');
    f.db.exec("DELETE FROM videos WHERE id='large'");
    assert.equal(f.integration.refresh().snapshot.status,'ready');
    assert.equal(f.integration.status().automatic.lastSource,'manual');
    f.store.update('GLOBAL',1,{mode:'off',absoluteWeight:.5,maxAdjustment:.25},'admin');
    assert.equal(f.integration.autoRefreshTick(),'disabled');
  }finally{f.db.close();}
});

test('only eligible experimental feeds receive signed control and treatment exposure tokens',async()=>{
  const f=fixture();try{
    const signer=createExposureSigner();
    const integration=createRecommendationIntegration(f.db,config,()=>at,f.store,signer);
    const service=createVideoService({videos:f.repo,clock:()=>at,recommendations:integration});
    integration.refresh();
    f.store.update('GLOBAL',0,{mode:'preview',absoluteWeight:.5,maxAdjustment:.25},'admin');
    const accounts=Array.from({length:1000},(_,i)=>'account'+i);
    const a=accounts.find(id=>experimentBucket(id)<10)!;
    const b=accounts.find(id=>experimentBucket(id)>=10)!;
    integration.update({mode:'shadow',weight:1,experimentPercent:10},()=>{});
    assert.ok((await service.feed(filters,{id:a})).videos.every(v=>!v.recommendation_exposure));
    integration.update({mode:'experimental',weight:1,experimentPercent:10},()=>{});
    const treatment=(await service.feed(filters,{id:a})).videos;
    const control=(await service.feed(filters,{id:b})).videos;
    assert.ok(treatment.length>0&&control.length>0);
    for(const [rows,id,arm] of [[treatment,a,'treatment'],[control,b,'control']] as const){
      for(const row of rows){
        assert.equal(typeof row.recommendation_exposure,'string');
        assert.equal(signer.verify(String(row.recommendation_exposure),id,row.id,config.region,at)?.arm,arm);
      }
    }
    const token=treatment[0].recommendation_exposure;
    assert.equal(signer.verify(String(token),a,treatment[0].id,config.region,at)?.experiment,
      signer.verify(String(control[0].recommendation_exposure),b,control[0].id,config.region,at)?.experiment);
    assert.ok((await service.feed(filters,null)).videos.every(v=>!v.recommendation_exposure));
    assert.ok((await service.feed({...filters,sort:'latest'},{id:a})).videos.every(v=>!v.recommendation_exposure));
    f.store.update('GLOBAL',1,{mode:'off',absoluteWeight:.5,maxAdjustment:.25},'admin');
    assert.ok((await service.feed(filters,{id:a})).videos.every(v=>!v.recommendation_exposure));
  }finally{f.db.close();}
});

test('enhanced signals are opt-in, require matching snapshot and preserve shadow/control and global stop',async()=>{
  const f=fixture();try{
    assert.equal(f.integration.status().settings.enhancedSignals,false);
    f.store.update('GLOBAL',0,{mode:'preview',absoluteWeight:.5,maxAdjustment:.25},'admin');
    const id=Array.from({length:1000},(_,i)=>'account'+i).find(id=>experimentBucket(id)<10)!;
    f.integration.refresh();
    f.integration.update({mode:'experimental',weight:1,experimentPercent:10,enhancedSignals:true},()=>{});
    const rows=await f.repo.feed(filters),legacy=rankRecommendations(rows,context,at);
    assert.deepEqual((await f.service.feed(filters,{id})).videos,legacy);
    f.setTime(at+60001);f.integration.refresh();
    assert.equal(f.integration.status().version,'watch-quality-v2');
    assert.ok(f.integration.status().snapshot.extras);
    const before=rankRecommendations(rows,context,at+60001);
    const treatment=(await f.service.feed(filters,{id})).videos;
    assert.ok(treatment.some((v,i)=>v.recommendation_score!==before[i]?.recommendation_score||v.id!==before[i]?.id));
    assert.deepEqual((await f.service.feed(filters,null)).videos,before);
    f.integration.update({mode:'shadow',weight:1,experimentPercent:10},()=>{});
    assert.deepEqual((await f.service.feed(filters,{id})).videos,before);
    f.integration.update({mode:'legacy',weight:0,experimentPercent:0},()=>{});
    assert.equal(f.integration.status().settings.enhancedSignals,false);
  }finally{f.db.close();}
});
