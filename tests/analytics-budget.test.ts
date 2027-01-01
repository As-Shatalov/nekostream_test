import test from 'node:test';
import assert from 'node:assert/strict';
import {createCoverageTracker,COVERAGE_BUFFER_BYTES,MAX_BIN_INTERVALS} from '../src/shared/retention.ts';
import {createProgressBudget} from '../src/client/features/player/progress-budget.ts';
import {createReportBudget,AnalyticsBudgetError,MAX_REPORT_ROWS} from '../src/server/modules/analytics/budget.ts';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {createReportingRepository} from '../src/server/modules/analytics/repository.ts';
import {createReportingService} from '../src/server/modules/analytics/service.ts';
import {createAnalyticsRepository} from '../src/server/modules/views/analytics-repository.ts';

const stamp='2026-03-01T10:00:00.000Z';
function fixture(){
  const db=openDatabase(':memory:');initializeSchema(db);
  for(const id of ['owner','other'])db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run(id,id+'@example.test',id,id,'hash',stamp);
  for(const [id,owner] of [['v','owner'],['foreign','other']])db.prepare('INSERT INTO videos(id,creator_id,title,video_url,duration_seconds,published_at,created_at) VALUES (?,?,?,?,?,?,?)').run(id,owner,id,'/uploads/'+id+'.mp4',100,stamp,stamp);
  const add=db.prepare('INSERT INTO video_views(id,video_id,session_id,viewer_key,created_at,counted,counted_at,watch_seconds) VALUES (?,?,?,?,?,?,?,?)');
  const cover=db.prepare('INSERT INTO video_view_coverage(view_id,duration_seconds,bins_json) VALUES (?,?,?)');
  function session(id:string,video='v',date=stamp,coverage?:number[]){
    add.run(id,video,id,id,date,1,date,10);
    if(coverage)cover.run(id,100,JSON.stringify(coverage));
  }
  return {db,session};
}
test('fixed coverage buffers preserve interval union and bound pathological disjoint seeks',()=>{
  assert.equal(COVERAGE_BUFFER_BYTES,25700);
  const c=createCoverageTracker();
  for(let i=0;i<MAX_BIN_INTERVALS;i++)c.add(i*.04,i*.04+.01,100);
  const before=c.snapshot()!;
  assert.ok(Math.abs(before.bins[0]-.16)<.001);
  for(let i=0;i<100_000;i++)c.add(.8,.81,100);
  assert.deepEqual(c.snapshot(),before);
  c.add(0,1,100);
  assert.equal(c.snapshot()!.bins[0],1);
  c.add(5,5.5,100);c.add(4.5,5.25,100);c.add(5.5,6,100);
  assert.equal(c.snapshot()!.bins[4],.5);assert.equal(c.snapshot()!.bins[5],1);
});
test('player permits one request and collapses trailing work; cleanup aborts and clears state',()=>{
  const b=createProgressBudget();
  const first=b.start()!;assert.equal(b.busy(),true);
  for(let i=0;i<1000;i++){assert.equal(b.start(),null);b.defer();}
  assert.equal(first.finish(),true);assert.equal(b.busy(),false);
  const second=b.start()!;b.defer();b.cancel();
  assert.equal(second.signal.aborted,true);assert.equal(b.busy(),false);
  const third=b.start()!;
  assert.equal(second.finish(),false);assert.equal(b.busy(),true);
  assert.equal(third.finish(),false);assert.equal(b.busy(),false);
});
test('player timeout aborts a hung request',async()=>{
  const b=createProgressBudget(5),r=b.start()!;
  await new Promise<void>(resolve=>r.signal.addEventListener('abort',()=>resolve(),{once:true}));
  assert.equal(r.signal.aborted,true);assert.equal(r.finish(),false);assert.equal(b.busy(),false);
});
test('global report budget refills without an unbounded queue or per-user map',()=>{
  let now=1000;
  const b=createReportBudget({capacity:3,perSecond:2,clock:()=>now});
  assert.equal(b.take(),true);assert.equal(b.take(),true);assert.equal(b.take(),true);
  assert.equal(b.take(),false);now+=499;assert.equal(b.take(),false);
  now++;assert.equal(b.take(),true);assert.equal(b.take(),false);
  now+=100_000;
  assert.equal(b.take(),true);assert.equal(b.take(),true);assert.equal(b.take(),true);assert.equal(b.take(),false);
  now-=1000;assert.equal(b.take(),false);
});
test('oversized reports fail explicitly rather than publishing partial data; ownership and periods preserved',()=>{
  const f=fixture();try{
    assert.equal(MAX_REPORT_ROWS,50_000);
    for(let i=0;i<4;i++)f.session('s'+i,'v',i===0?'2026-02-01T10:00:00.000Z':stamp);
    f.session('foreign','foreign');
    const reports=createReportingService(createReportingRepository(f.db,3),()=>Date.parse(stamp)+1);
    assert.throws(()=>reports.report({ownerId:'owner'},90),AnalyticsBudgetError);
    assert.throws(()=>reports.report({platform:true},7),AnalyticsBudgetError);
    assert.equal(reports.report({ownerId:'owner'},7)?.summary.creditedViews,3);
    assert.equal(reports.report({ownerId:'other'},7)?.summary.creditedViews,1);
    assert.equal(reports.report({ownerId:'other',videoId:'v'},90),null);
    const legacy=createAnalyticsRepository(f.db,3);
    assert.throws(()=>legacy.channel('owner'),AnalyticsBudgetError);
    assert.throws(()=>legacy.read('v','owner'),AnalyticsBudgetError);
    assert.equal(legacy.read('v','other'),null);
    assert.equal(legacy.channel('other').totals.videos,1);
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM video_views').get()?.c,5);
  }finally{f.db.close();}
});
test('retention keyset pagination handles equal timestamps and selects exactly latest 5000 records',()=>{
  const f=fixture();try{
    f.db.exec('BEGIN');
    for(let i=0;i<5001;i++)f.session('s'+String(i).padStart(5,'0'),'v',stamp,Array(100).fill(i===0?0:1));
    f.db.exec('COMMIT');
    const r=createReportingService(createReportingRepository(f.db),()=>Date.parse(stamp)+1).report({ownerId:'owner',videoId:'v'},7)!;
    assert.equal(r.retention?.sampleSessions,5000);
    assert.equal(r.retention?.sampleLimited,true);
    assert.equal(r.retention?.averageCoveragePercent,100);
    assert.equal(r.summary.creditedViews,5001);
  }finally{f.db.close();}
});
