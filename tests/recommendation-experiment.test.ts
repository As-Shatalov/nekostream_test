import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {createExperimentStore,ExperimentConflict} from '../src/server/modules/videos/experiment-store.ts';
import {defaultExperimentPolicy,experimentUpdateSchema,resolveExperimentPolicy} from '../src/server/modules/videos/experiment-policy.ts';
import {createExperimentService} from '../src/server/modules/videos/experiment-service.ts';
import {createReportingRepository} from '../src/server/modules/analytics/repository.ts';
import {createReportingService} from '../src/server/modules/analytics/service.ts';
import {previewWatchQualityAdjustment,rankRecommendations} from '../src/server/modules/videos/recommendations.ts';
import {DEFAULT_RECOMMENDATIONS} from '../src/server/region-policy.ts';
import {updateVideoRegionRule} from '../src/server/region-store.ts';
import type {Video} from '../src/server/modules/videos/types.ts';

const stamp='2026-03-01T10:00:00.000Z',at=Date.parse(stamp)+1;
const config={enabled:true,region:'EU' as const};
const settings={mode:'preview' as const,absoluteWeight:.5,maxAdjustment:.25};
function fixture(){
  const db=openDatabase(':memory:');initializeSchema(db);
  for(const id of ['admin','owner','a','b','c','d','e'])db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run(id,id+'@example.test',id,id,'hash',stamp);
  let count=0;
  const store=createExperimentStore(db,(actor,action,targetType,targetId,metadata)=>{
    db.prepare('INSERT INTO audit_logs(id,actor_id,action,target_type,target_id,metadata,created_at) VALUES (?,?,?,?,?,?,?)').run('audit-'+(++count),actor,action,targetType,targetId,JSON.stringify(metadata),stamp);
  },()=>stamp);
  const service=createExperimentService(db,store,createReportingService(createReportingRepository(db,undefined,config),()=>at),config);
  function video(id:string,owner='owner',seconds=40,visibility='public'){
    db.prepare('INSERT INTO videos(id,creator_id,title,video_url,category,visibility,duration_seconds,published_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(id,owner,id,'/uploads/'+id+'.mp4','Art',visibility,100,stamp,stamp);
    const add=db.prepare('INSERT INTO video_views(id,video_id,session_id,viewer_key,created_at,counted,counted_at,watch_seconds) VALUES (?,?,?,?,?,1,?,?)');
    for(let i=0;i<20;i++)add.run(id+'-'+i,id,id+'-'+i,'viewer-'+i,stamp,stamp,seconds);
  }
  function peers(){for(let i=0;i<10;i++)video('peer'+i,['a','b','c','d','e'][i%5],60);}
  return {db,store,service,video,peers};
}

test('global disable overrides regional preview and inheritance preserves global weights',()=>{
  const f=fixture();try{
    assert.equal(f.store.list().length,4);
    assert.ok(f.store.list().every(r=>r.effective.mode==='off'));
    f.store.update('EU',0,{...settings,absoluteWeight:.2},'admin');
    assert.equal(f.store.effective('EU').mode,'off');
    f.store.update('GLOBAL',0,settings,'admin');
    assert.equal(f.store.effective('EU').absoluteWeight,.2);
    assert.equal(f.store.effective('RU').mode,'preview');
    assert.equal(f.store.effective('RU').absoluteWeight,.5);
    f.store.update('RU',0,{...settings,mode:'off'},'admin');
    assert.equal(f.store.effective('RU').mode,'off');
    f.store.update('GLOBAL',1,{...settings,mode:'off'},'admin');
    assert.ok(f.store.list().every(r=>r.effective.mode==='off'));
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM recommendation_experiments').get()?.c,3);
  }finally{f.db.close();}
});
test('updates reject arbitrary code, unknown fields, invalid numbers and stale revisions',()=>{
  const f=fixture();try{
    for(const input of [{...settings,mode:'live'},{...settings,maxAdjustment:1},{...settings,absoluteWeight:-1},{...settings,code:'return 1'},{...settings,absoluteWeight:Infinity}]){
      assert.equal(experimentUpdateSchema.safeParse({revision:0,settings:input}).success,false);
    }
    assert.throws(()=>f.store.update('GLOBAL',0,{...settings,mode:'inherit'},'admin'));
    f.store.update('GLOBAL',0,settings,'admin');
    assert.throws(()=>f.store.update('GLOBAL',0,{...settings,mode:'off'},'admin'),ExperimentConflict);
    assert.equal(f.store.effective('GLOBAL').mode,'preview');
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM audit_logs').get()?.c,1);
    initializeSchema(f.db);
    assert.equal(f.store.effective('GLOBAL').globalRevision,1);
  }finally{f.db.close();}
});
test('audit failure rolls back configuration atomically',()=>{
  const f=fixture();try{
    const store=createExperimentStore(f.db,()=>{throw new Error('audit unavailable');});
    assert.throws(()=>store.update('GLOBAL',0,settings,'admin'),/audit unavailable/);
    assert.equal(store.effective('GLOBAL').mode,'off');
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM recommendation_experiments').get()?.c,0);
  }finally{f.db.close();}
});
test('preview is disabled by default, uses real peer sample and bounded saved settings',()=>{
  const f=fixture();try{
    f.video('target');
    assert.equal(f.service.preview('EU','target',7).status,'disabled');
    f.store.update('GLOBAL',0,settings,'admin');
    assert.equal(f.service.preview('EU','target',7).status,'insufficient');
    f.peers();
    const ready=f.service.preview('EU','target',7);
    assert.equal(ready.status,'ready');
    assert.equal(ready.liveRankingChanged,false);
    assert.equal(ready.liveAlgorithm,'legacy-v1');
    assert.ok(ready.adjustment!==null&&ready.adjustment<0&&ready.adjustment>=-.25);
    if(ready.status!=='ready')throw new Error('preview expected');
    assert.equal(ready.sample.pairs,20);assert.equal(ready.reference.pairs,200);
    f.store.update('EU',0,{...settings,maxAdjustment:0},'admin');
    assert.equal(f.service.preview('EU','target',7).adjustment,0);
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM video_views').get()?.c,220);
    f.store.update('GLOBAL',1,{...settings,mode:'off'},'admin');
    assert.equal(f.service.preview('EU','target',7).status,'disabled');
  }finally{f.db.close();}
});
test('private, blocked and moderated videos cannot enter preview regardless of selected policy region',()=>{
  const f=fixture();try{
    f.store.update('GLOBAL',0,settings,'admin');
    f.video('private','owner',40,'private');f.video('blocked');f.video('restricted');
    updateVideoRegionRule(f.db,'blocked','EU','blocked','','admin');
    f.db.exec("UPDATE videos SET moderation_state='restricted' WHERE id='restricted'");
    for(const id of ['private','blocked','restricted','missing'])assert.equal(f.service.preview('RU',id,7).status,'ineligible');
  }finally{f.db.close();}
});
test('bounded parameter changes do not change legacy ranking',()=>{
  const f=fixture();try{
    const videos=[{id:'a',creator_id:'owner',category:'Art',published_at:stamp,views:10,likes:2,favorites_count:0,comments_count:0},{id:'b',creator_id:'a',category:'Art',published_at:stamp,views:100,likes:0,favorites_count:0,comments_count:0}] as unknown as Video[];
    const context={affinities:new Set<string>(),followedCreators:new Set<string>(),weights:DEFAULT_RECOMMENDATIONS};
    const before=rankRecommendations(videos,context,at);
    f.store.update('GLOBAL',0,{...settings,absoluteWeight:1,maxAdjustment:.1},'admin');
    assert.deepEqual(rankRecommendations(videos,context,at),before);
    const sample={viewerVideoPairs:100,creditedSessions:100,averageWatchSeconds:100,averagePercentageViewed:100};
    const ref={...sample,averageWatchSeconds:50,averagePercentageViewed:50};
    assert.ok(previewWatchQualityAdjustment(sample,ref,{absoluteWeight:1,maxAdjustment:.1})<=.1);
    assert.equal(previewWatchQualityAdjustment(sample,ref,{absoluteWeight:1,maxAdjustment:0}),0);
    assert.equal(previewWatchQualityAdjustment(sample,ref,{absoluteWeight:1,maxAdjustment:100}),0);
  }finally{f.db.close();}
});
