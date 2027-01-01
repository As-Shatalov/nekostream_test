import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {createTrafficCollector,trafficBatchSchema,attributeCreditedView,readTraffic,TRAFFIC_MAX_ROWS} from '../src/server/modules/analytics/traffic.ts';
import {reportPeriod} from '../src/server/modules/analytics/period.ts';
import {createReportingRepository} from '../src/server/modules/analytics/repository.ts';
import {createReportingService} from '../src/server/modules/analytics/service.ts';
import {createViewRepository} from '../src/server/modules/views/repository.ts';
import {createViewService} from '../src/server/modules/views/service.ts';
import {updateVideoRegionRule} from '../src/server/region-store.ts';
import {createTrafficQueue} from '../src/client/features/analytics/traffic.ts';
import type {TrafficEvent} from '../src/shared/traffic.ts';

const stamp='2026-03-01T10:00:00.000Z',at=Date.parse(stamp);
function fixture(){
  const db=openDatabase(':memory:');initializeSchema(db);
  for(const id of ['owner','other'])db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run(id,id+'@example.test',id,id,'hash',stamp);
  for(const [id,owner,visibility] of [['v','owner','public'],['foreign','other','public'],['private','owner','private'],['blocked','owner','public']]){
    db.prepare('INSERT INTO videos(id,creator_id,title,video_url,visibility,status,duration_seconds,published_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(id,owner,id,'/uploads/'+id+'.mp4',visibility,'published',100,stamp,stamp);
  }
  updateVideoRegionRule(db,'blocked','EU','blocked','','admin');
  let now=at;
  const config={enabled:true,region:'EU' as const,playbackEnabled:true};
  const collector=createTrafficCollector(db,config,()=>now);
  const views=createViewService({views:createViewRepository(db,config),uid:randomUUID,clock:()=>now});
  const reporting=createReportingService(createReportingRepository(db),()=>now+1);
  const event=(videoId='v',source:TrafficEvent['source']='recommended'):TrafficEvent=>({id:randomUUID(),videoId,source,kind:'impression'});
  const click=(e:TrafficEvent):TrafficEvent=>({...e,kind:'click'});
  return {db,collector,views,reporting,event,click,advance:(ms:number)=>{now+=ms;},report:()=>reporting.report({ownerId:'owner',videoId:'v'},7)!.traffic};
}
test('batch validation bounds count and rejects invalid identities and sources',()=>{
  const e={id:randomUUID(),videoId:'v',source:'search',kind:'impression'};
  assert.ok(trafficBatchSchema.safeParse({events:[e]}).success);
  for(const events of [[],Array(17).fill(e),[{...e,id:'fake'}],[{...e,source:'external'}],[{...e,kind:'credit'}]])assert.equal(trafficBatchSchema.safeParse({events}).success,false);
});
test('impressions and clicks are idempotent and require matching viewer, video and source',()=>{
  const f=fixture();try{
    const e=f.event();
    f.collector.record([f.click(e)],'viewer');
    assert.equal(f.report().overall?.impressions,0);
    f.collector.record([e,e],'viewer');
    f.collector.record([f.click(e)],'wrong');
    f.collector.record([{...f.click(e),source:'search'}],'viewer');
    f.collector.record([{...f.click(e),videoId:'foreign'}],'viewer');
    assert.equal(f.report().overall?.clicks,0);
    f.collector.record([f.click(e),f.click(e)],'viewer');
    assert.deepEqual(f.report().overall,{impressions:1,clicks:1,creditedViews:0,ctr:100});
  }finally{f.db.close();}
});
test('private, blocked and moderated content is excluded and owner reports remain scoped',()=>{
  const f=fixture();try{
    f.db.exec("UPDATE videos SET moderation_state='restricted' WHERE id='foreign'");
    f.collector.record([f.event('private'),f.event('blocked'),f.event('foreign'),f.event('missing'),f.event()],'viewer');
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM analytics_impressions').get()?.c,1);
    assert.equal(f.reporting.report({ownerId:'other',videoId:'v'},7),null);
    assert.equal(f.reporting.report({ownerId:'other'},7)?.traffic.overall?.impressions,0);
    assert.equal(f.reporting.report({platform:true},7)?.traffic.overall?.impressions,1);
    assert.ok(!JSON.stringify(f.report()).includes('"viewer"'));
  }finally{f.db.close();}
});
test('credited view attribution is transactional, same viewer only, once per impression',()=>{
  const f=fixture();try{
    const e=f.event('v','search');
    f.collector.record([e,f.click(e)],'viewer');
    const record=(key:string,sessionId:string,watchSeconds:number)=>f.views.record({videoId:'v',viewer:null,viewerKey:key,progress:{sessionId,watchSeconds,completion:.5,impressionId:e.id}});
    record('wrong','wrong-session',5);f.advance(15000);record('wrong','wrong-session',20);
    assert.equal(f.report().overall?.creditedViews,0);
    record('viewer','right-session',5);f.advance(15000);
    const result=record('viewer','right-session',20);
    assert.equal(result?.countedView,true);
    assert.equal(f.report().overall?.creditedViews,1);
    record('viewer','right-session',20);
    assert.equal(f.report().overall?.creditedViews,1);
    assert.equal(f.report().sources.find(s=>s.source==='search')?.creditedViews,1);
    assert.equal(f.reporting.report({ownerId:'owner',videoId:'v'},7)?.summary.creditedViews,2);
  }finally{f.db.close();}
});
test('expired events are not attributed, old rows are pruned and cap counters follow deletions',()=>{
  const f=fixture();try{
    const e=f.event();f.collector.record([e],'viewer');f.advance(25*3600000);
    f.collector.record([f.click(e)],'viewer');
    assert.equal(f.db.prepare('SELECT clicked_at FROM analytics_impressions WHERE id=?').get(e.id)?.clicked_at,null);
    f.advance(91*86400000);
    const next=f.event();f.collector.record([next],'viewer');
    assert.equal(f.db.prepare('SELECT row_count FROM analytics_traffic_budget').get()?.row_count,1);
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM analytics_impressions').get()?.c,1);
    f.db.exec("DELETE FROM videos WHERE id='v'");
    assert.equal(f.db.prepare('SELECT row_count FROM analytics_traffic_budget').get()?.row_count,0);
  }finally{f.db.close();}
});
test('storage cap rejects new impressions and oversized traffic reports do not truncate CTR',()=>{
  const f=fixture();try{
    f.db.prepare('UPDATE analytics_traffic_budget SET row_count=?').run(TRAFFIC_MAX_ROWS);
    f.collector.record([f.event()],'viewer');
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM analytics_impressions').get()?.c,0);
    f.db.exec('UPDATE analytics_traffic_budget SET row_count=0');
    f.collector.record([f.event(),f.event()],'viewer');
    const r=readTraffic(f.db,{ownerId:'owner'},reportPeriod(7,at+1),1);
    assert.deepEqual(r,{available:false,reason:'row_budget',overall:null,sources:[]});
    assert.equal(f.report().overall?.ctr,0);
  }finally{f.db.close();}
});
test('client queue is bounded and sends batches serially without retrying failures',async()=>{
  let release:()=>void=()=>{};
  const calls:TrafficEvent[][]=[];
  const q=createTrafficQueue(async(events)=>{
    calls.push(events);
    if(calls.length===1)await new Promise<void>(resolve=>{release=resolve;});
    else throw new Error('test network failure');
  },1);
  const event=():TrafficEvent=>({id:randomUUID(),videoId:'v',source:'search',kind:'impression'});
  for(let i=0;i<64;i++)assert.equal(q.add(event()),true);
  assert.equal(q.add(event()),false);
  // Observe actual asynchronous batch delivery instead of relying on exact timing.
  for(let i=0;i<100&&!calls.length;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(calls.length,1);assert.equal(calls[0].length,16);
  await new Promise(r=>setTimeout(r,10));assert.equal(calls.length,1);
  release();
  for(let i=0;i<100&&calls.length<4;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(calls.length,4);assert.ok(calls.every(c=>c.length===16));
  await new Promise(r=>setTimeout(r,10));assert.equal(calls.length,4);
});
