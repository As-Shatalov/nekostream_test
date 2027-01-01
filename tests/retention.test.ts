import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createCoverageTracker,emptyCoverage} from '../src/shared/retention.ts';
import {mergeCoverage} from '../src/server/modules/views/retention.ts';
import {viewProgressSchema} from '../src/server/modules/views/validation.ts';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {createViewRepository} from '../src/server/modules/views/repository.ts';
import {createViewService} from '../src/server/modules/views/service.ts';
import {createReportingRepository} from '../src/server/modules/analytics/repository.ts';
import {createReportingService} from '../src/server/modules/analytics/service.ts';
import {updateVideoRegionRule} from '../src/server/region-store.ts';

const stamp='2026-03-01T12:00:00.000Z';
const owner={id:'owner',role:'user'},viewer={id:'viewer',role:'user'};
const approx=(a:number,b:number)=>assert.ok(Math.abs(a-b)<.00001,`${a} != ${b}`);
function snapshot(start:number,end:number,duration=100){
  const tracker=createCoverageTracker();tracker.add(start,end,duration);return tracker.snapshot()!;
}
function fixture(){
  const db=openDatabase(':memory:');initializeSchema(db);
  for(const id of ['owner','viewer'])db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run(id,id+'@example.test',id,id,'hash',stamp);
  for(const [id,visibility,status] of [['v','public','published'],['private','private','published'],['blocked','public','published'],['draft','public','draft']]){
    db.prepare('INSERT INTO videos(id,creator_id,title,video_url,visibility,status,duration_seconds,published_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(id,owner.id,id,'/uploads/'+id+'.mp4',visibility,status,100,stamp,stamp);
  }
  updateVideoRegionRule(db,'blocked','EU','blocked','','admin');
  let at=Date.parse(stamp);
  const views=createViewService({views:createViewRepository(db,{enabled:true,region:'EU',playbackEnabled:true}),uid:randomUUID,clock:()=>at});
  const reporting=createReportingService(createReportingRepository(db),()=>at+1);
  function record(watchSeconds:number,coverage?:ReturnType<typeof snapshot>,session='session-one',videoId='v'){
    return views.record({videoId,viewer,viewerKey:viewer.id,progress:{sessionId:session,watchSeconds,currentTime:watchSeconds,completion:Math.min(1,watchSeconds/100),coverage}});
  }
  return {db,record,reporting,advance:(seconds:number)=>{at+=seconds*1000;}};
}
test('coverage tracker unions overlapping and replayed segments without filling seek gaps',()=>{
  const tracker=createCoverageTracker();
  tracker.add(0,2.5,100);tracker.add(1,2.5,100);tracker.add(50,51,100);
  const result=tracker.snapshot()!;
  assert.equal(result.bins.length,100);
  assert.deepEqual(result.bins.slice(0,4),[1,1,.5,0]);
  assert.equal(result.bins[49],0);assert.equal(result.bins[50],1);
  approx(result.bins.reduce((a,b)=>a+b,0),3.5);
  tracker.add(2.5,3,200);tracker.add(5,4,100);
  assert.deepEqual(tracker.snapshot(),result);
});
test('coverage is bounded and monotonic; invalid and impossible reports are ignored',()=>{
  const a=snapshot(0,5),b=snapshot(50,55);
  const accepted=mergeCoverage(a,null,100,5)!;
  assert.deepEqual(mergeCoverage(a,accepted,100,5),accepted);
  const merged=mergeCoverage(b,accepted,100,5)!;
  assert.equal(merged.bins[50],1);assert.equal(merged.bins[0],1);
  assert.equal(mergeCoverage(snapshot(0,100),null,100,5),null);
  assert.equal(mergeCoverage({...a,duration:200},null,100,5),null);
  assert.equal(mergeCoverage({...a,bins:[1]},null,100,5),null);
  assert.equal(mergeCoverage(a,null,0,5),null);
  assert.equal(mergeCoverage({duration:100,bins:emptyCoverage()},null,100,5),null);
});
test('legacy payload remains accepted and new coverage shape has strict size and values',()=>{
  const base={sessionId:'session-one',watchSeconds:5,completion:.05};
  assert.deepEqual(viewProgressSchema.parse(base),base);
  assert.ok(viewProgressSchema.parse({...base,coverage:snapshot(0,5)}).coverage);
  for(const coverage of [{duration:100,bins:[1]},{duration:0,bins:emptyCoverage()},{duration:100,bins:Array(100).fill(1.1)}])assert.throws(()=>viewProgressSchema.parse({...base,coverage}));
});
test('report includes measured uncredited sessions, excludes legacy and denied videos, and keeps owner scope',()=>{
  const f=fixture();try{
    f.record(5,snapshot(0,5));
    f.advance(5);
    f.record(10,snapshot(0,10));
    f.record(5,snapshot(50,55),'session-two');
    f.record(5,undefined,'legacy-session');
    for(const id of ['private','blocked','draft'])assert.equal(f.record(5,snapshot(0,5),'denied-session',id),null);
    const r=f.reporting.report({ownerId:owner.id,videoId:'v'},7)!;
    assert.equal(r.retention?.sampleSessions,2);
    approx(r.retention!.averageCoveragePercent!,7.5);
    assert.equal(r.retention?.points[0].coveragePercent,50);
    assert.equal(r.retention?.points[20].coveragePercent,0);
    assert.equal(r.retention?.points[50].coveragePercent,50);
    assert.equal(r.retention?.points.length,100);
    assert.equal(f.reporting.report({ownerId:viewer.id,videoId:'v'},7),null);
    assert.equal(f.reporting.report({ownerId:owner.id},7)?.retention,null);
    assert.equal(f.reporting.report({platform:true},7)?.retention,null);
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM video_view_coverage').get()?.c,2);
    assert.ok(!JSON.stringify(r.retention).includes('session-one'));
  }finally{f.db.close();}
});
test('impossible coverage does not change legacy watch accounting and missing data stays unknown',()=>{
  const f=fixture();try{
    const result=f.record(5,snapshot(0,100))!;
    assert.equal(result.watchSeconds,5);
    const report=f.reporting.report({ownerId:owner.id,videoId:'v'},7)!;
    assert.equal(report.retention?.sampleSessions,0);
    assert.equal(report.retention?.averageCoveragePercent,null);
    assert.deepEqual(report.retention?.points,[]);
    f.advance(5);f.record(10,snapshot(0,10));
    assert.equal(f.reporting.report({ownerId:owner.id,videoId:'v'},7)?.retention?.sampleSessions,1);
    f.db.exec("UPDATE videos SET duration_seconds=200 WHERE id='v'");
    assert.equal(f.reporting.report({ownerId:owner.id,videoId:'v'},7)?.retention?.sampleSessions,0);
  }finally{f.db.close();}
});
test('coverage is atomic with session writes and deleted with its parent',()=>{
  const f=fixture();try{
    f.db.exec("CREATE TRIGGER reject_coverage BEFORE INSERT ON video_view_coverage BEGIN SELECT RAISE(ABORT,'coverage failure'); END");
    assert.throws(()=>f.record(5,snapshot(0,5)),/coverage failure/);
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM video_views').get()?.c,0);
    f.db.exec('DROP TRIGGER reject_coverage');
    f.record(5,snapshot(0,5));f.record(5,snapshot(0,5));
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM video_view_coverage').get()?.c,1);
    f.db.exec("DELETE FROM videos WHERE id='v'");
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM video_view_coverage').get()?.c,0);
  }finally{f.db.close();}
});
