import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {createReportingRepository} from '../src/server/modules/analytics/repository.ts';
import {createReportingService} from '../src/server/modules/analytics/service.ts';
import {readComparison} from '../src/server/modules/analytics/comparison.ts';
import {reportPeriod} from '../src/server/modules/analytics/period.ts';
import {buildCreatorInsights} from '../src/server/modules/analytics/insights.ts';
import {updateVideoRegionRule} from '../src/server/region-store.ts';
import type {QualitySample} from '../src/server/modules/analytics/quality.ts';
import type {RetentionReport} from '../src/server/modules/analytics/retention.ts';
import type {TrafficReport} from '../src/server/modules/analytics/traffic.ts';

const stamp='2026-03-01T10:00:00.000Z',at=Date.parse(stamp)+1;
const config={enabled:true,region:'EU' as const};
const period=reportPeriod(7,at);
const emptyTraffic:TrafficReport={available:true,overall:{impressions:0,clicks:0,creditedViews:0,ctr:null},sources:[]};
const quality:QualitySample={viewerVideoPairs:20,creditedSessions:20,averageWatchSeconds:40,averagePercentageViewed:40};
function fixture(){
  const db=openDatabase(':memory:');initializeSchema(db);
  for(const id of ['owner','a','b','c','d','e','f'])db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run(id,id+'@example.test',id,id,'hash',stamp);
  function video(id:string,owner='owner',duration=100,category='Art',visibility='public'){
    db.prepare('INSERT INTO videos(id,creator_id,title,video_url,category,visibility,duration_seconds,published_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(id,owner,id,'/uploads/'+id+'.mp4',category,visibility,duration,stamp,stamp);
  }
  function sessions(id:string,seconds:number,n=20,keyPrefix='viewer'){
    const add=db.prepare('INSERT INTO video_views(id,video_id,session_id,viewer_key,created_at,counted,counted_at,watch_seconds) VALUES (?,?,?,?,?,1,?,?)');
    for(let i=0;i<n;i++){const key=keyPrefix+i;add.run(id+'-'+key,id,id+'-'+key,key,stamp,stamp,seconds);}
  }
  video('target');sessions('target',40);
  function peers(){for(let i=0;i<10;i++){const id='peer'+i;video(id,['a','b','c','d','e'][i%5]);sessions(id,60);}}
  function own(){for(let i=0;i<3;i++){const id='own'+i;video(id,'owner',100,'Art',i===0?'private':'public');sessions(id,50);}}
  const report=()=>createReportingService(createReportingRepository(db,undefined,config),()=>at).report({ownerId:'owner',videoId:'target'},7)!;
  return {db,video,sessions,peers,own,report};
}
test('comparison uses same pair cohort and excludes current video, wrong category and duration',()=>{
  const f=fixture();try{
    f.own();f.peers();
    f.video('wrong','owner',100,'Gaming');f.sessions('wrong',100);
    f.video('long','owner',250);f.sessions('long',250);
    f.video('tiny','owner',100);f.sessions('tiny',100,19);
    const r=f.report();
    const [own,peers]=r.comparison!.groups;
    assert.equal(own.status,'ready');assert.equal(own.videoCount,3);
    assert.deepEqual(own.sample,{viewerVideoPairs:60,creditedSessions:60,averageWatchSeconds:50,averagePercentageViewed:50});
    assert.equal(peers.status,'ready');assert.equal(peers.videoCount,10);assert.equal(peers.sample?.viewerVideoPairs,200);
    assert.equal(peers.sample?.averagePercentageViewed,60);
    assert.equal(r.quality.overall.averagePercentageViewed,40);
    assert.equal(r.insights[0].kind,'comparison');assert.match(r.insights[0].observation,/50\.0%/);
    assert.ok(!JSON.stringify(r.comparison).includes('peer0'));
    assert.ok(!JSON.stringify(r.comparison).includes('viewer0'));
  }finally{f.db.close();}
});
test('peer group excludes restricted, private, regional and own content; insufficient data stays hidden',()=>{
  const f=fixture();try{
    f.peers();f.own();
    f.db.exec("UPDATE videos SET visibility='private' WHERE id='peer0'");
    f.db.exec("UPDATE videos SET moderation_state='restricted' WHERE id='peer1'");
    updateVideoRegionRule(f.db,'peer2','EU','hidden','','admin');
    const g=f.report().comparison!.groups[1];
    assert.deepEqual(g,{kind:'peers',status:'insufficient',videoCount:null,sample:null});
    f.db.exec("UPDATE videos SET visibility='private' WHERE id='target'");
    assert.equal(f.report().comparison!.groups[1].status,'ineligible');
    assert.equal(f.report().comparison!.groups[0].status,'ready');
    assert.equal(readComparison(f.db,'target','a',period,50000,config),null);
  }finally{f.db.close();}
});
test('ten videos from fewer than five creators do not expose a peer benchmark',()=>{
  const f=fixture();try{
    for(let i=0;i<10;i++){const id='solo'+i;f.video(id,'a');f.sessions(id,60);}
    assert.equal(f.report().comparison!.groups[1].status,'insufficient');
  }finally{f.db.close();}
});
test('comparison budget failure is explicit and independent of the current video totals',()=>{
  const f=fixture();try{
    f.own();f.peers();
    const r=createReportingService(createReportingRepository(f.db,30,config),()=>at).report({ownerId:'owner',videoId:'target'},7)!;
    assert.equal(r.summary.creditedViews,20);
    assert.deepEqual(r.comparison!.groups.map(g=>g.status),['budget','budget']);
    assert.deepEqual(r.insights,[]);
    const platform=createReportingService(createReportingRepository(f.db),()=>at).report({platform:true},7)!;
    assert.equal(platform.comparison,null);assert.deepEqual(platform.insights,[]);
  }finally{f.db.close();}
});
test('no comparisons for unknown duration and no confident hints for small samples',()=>{
  const f=fixture();try{
    f.own();f.db.exec("UPDATE videos SET duration_seconds=0 WHERE id='target'");
    assert.equal(f.report().comparison,null);
    assert.deepEqual(buildCreatorInsights({...quality,viewerVideoPairs:19},null,null,emptyTraffic),[]);
  }finally{f.db.close();}
});
test('coverage hints use adjacent windows, measured samples and precise time ranges',()=>{
  const retention:RetentionReport={sampleSessions:100,sampleLimited:false,durationSeconds:200,averageCoveragePercent:50,points:Array.from({length:100},(_,i)=>({percent:i+1,coveragePercent:i<30?80:30}))};
  const r=buildCreatorInsights(quality,null,retention,emptyTraffic);
  assert.equal(r.length,1);assert.equal(r[0].kind,'coverage');assert.deepEqual(r[0].rangeSeconds,[60,70]);
  assert.match(r[0].context,/не число ушедших/);
  assert.deepEqual(buildCreatorInsights(quality,null,{...retention,sampleSessions:99},emptyTraffic),[]);
  assert.deepEqual(buildCreatorInsights(quality,null,{...retention,points:retention.points.map(p=>({...p,coveragePercent:80}))},emptyTraffic),[]);
});
test('source hints compare only measured sufficiently large cohorts and do not imply causation',()=>{
  const traffic:TrafficReport={available:true,overall:null,sources:[
    {source:'recommended',impressions:200,clicks:20,ctr:10,creditedViews:10},
    {source:'search',impressions:200,clicks:8,ctr:4,creditedViews:4},
    {source:'top',impressions:5,clicks:5,ctr:100,creditedViews:0}
  ]};
  const r=buildCreatorInsights(quality,null,null,traffic);
  assert.equal(r.length,1);assert.equal(r[0].kind,'traffic');assert.match(r[0].observation,/10\.0%/);assert.match(r[0].observation,/4\.0%/);
  assert.deepEqual(buildCreatorInsights(quality,null,null,{...traffic,available:false}),[]);
  assert.deepEqual(buildCreatorInsights(quality,null,null,{...traffic,sources:traffic.sources.map(s=>({...s,impressions:199}))}),[]);
});
