import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../src/server/database/connection.ts';
import { initializeSchema } from '../src/server/database/migrations.ts';
import { createViewRepository } from '../src/server/modules/views/repository.ts';
import { createViewService } from '../src/server/modules/views/service.ts';
import { createAnalyticsRepository } from '../src/server/modules/views/analytics-repository.ts';
import { createAnalyticsService } from '../src/server/modules/views/analytics-service.ts';
import { normalizeProgress } from '../src/server/modules/views/progress.ts';
import { thresholdForVideo, VIEW_DEDUPE_MINUTES } from '../src/server/modules/views/metrics.ts';
import { viewProgressSchema } from '../src/server/modules/views/validation.ts';
import { updateVideoRegionRule } from '../src/server/region-store.ts';
import type { ViewViewer,ViewProgress } from '../src/server/modules/views/types.ts';
import type { DatabaseSync } from 'node:sqlite';

const playback={enabled:true,region:'EU' as const,playbackEnabled:true};
const stamp='2026-01-01T12:00:00.000Z';
const owner={id:'owner',role:'user'},viewer={id:'viewer',role:'user'},other={id:'other',role:'user'};
function setup(db:DatabaseSync){
  initializeSchema(db);
  for(const id of ['owner','viewer','other'])db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run(id,id+'@example.test',id,id,'hash',stamp);
  for(const [id,status,visibility] of [['v','published','public'],['private','published','private'],['unlisted','published','unlisted'],['draft','draft','public'],['regional','published','public']]){
    db.prepare('INSERT INTO videos(id,creator_id,title,video_url,status,visibility,duration_seconds,published_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(id,'owner',id,'/uploads/'+id+'.mp4',status,visibility,120,stamp,stamp);
  }
  updateVideoRegionRule(db,'regional','EU','blocked','','admin');
}
function fixture(){
  const db=openDatabase(':memory:');setup(db);
  let at=Date.parse(stamp);
  const service=createViewService({views:createViewRepository(db,playback),uid:randomUUID,clock:()=>at});
  const advance=(seconds:number)=>{at+=seconds*1000;};
  const record=(watchSeconds:number,options:{id?:string;who?:ViewViewer;key?:string;session?:string;position?:number;completion?:number}={})=>{
    const who=options.who===undefined?viewer:options.who;
    return service.record({videoId:options.id??'v',viewer:who,viewerKey:options.key??who?.id??'anonymous',progress:{sessionId:options.session??'session-one',watchSeconds,currentTime:options.position??watchSeconds,completion:options.completion??1}});
  };
  return {db,service,record,advance};
}

test('validation rejects invalid and out-of-range view reports',()=>{
  const base={sessionId:'session-one',watchSeconds:5,completion:0.1};
  assert.deepEqual(viewProgressSchema.parse(base),base);
  for(const change of [{sessionId:'x'},{watchSeconds:-1},{watchSeconds:86401},{watchSeconds:Infinity},{completion:2},{currentTime:-1}]){
    assert.throws(()=>viewProgressSchema.parse({...base,...change}));
  }
});

test('server elapsed bound, duration clamp and monotonic progress',()=>{
  const at=Date.parse(stamp);
  const data:ViewProgress={sessionId:'session-one',watchSeconds:86400,currentTime:86400,completion:1};
  const first=normalizeProgress(data,120,null,at);
  assert.equal(first.watchSeconds,5);
  assert.equal(first.currentTime,120);
  assert.equal(first.completion,5/120);
  const session={id:'id',watch_seconds:5,counted:0,created_at:stamp,last_seen_at:stamp,current_position:40,completion:5/120};
  assert.equal(normalizeProgress(data,120,session,at).watchSeconds,5);
  assert.equal(normalizeProgress(data,120,session,at+5000).watchSeconds,10);
  assert.equal(normalizeProgress(data,120,session,at-5000).watchSeconds,5);
  const stale=normalizeProgress({...data,watchSeconds:1,currentTime:1,completion:0},120,session,at+5000);
  assert.equal(stale.watchSeconds,5);assert.equal(stale.currentTime,40);
  assert.equal(stale.completion,5/120);
});

test('retries do not multiply watch seconds or public credits; dedupe spans sessions',()=>{
  const f=fixture();
  try{
    const first=f.record(86400)!;
    assert.equal(first.watchSeconds,5);
    const threshold=thresholdForVideo(120);
    assert.equal(first.countedView,threshold<=5);
    for(let i=0;i<5;i++)assert.equal(f.record(86400)?.watchSeconds,5);
    f.advance(Math.ceil(threshold)+1);
    const later=f.record(86400)!;
    assert.equal(later.countedView,threshold>5);
    assert.equal(later.publicViews,1);
    assert.equal(f.record(86400)?.countedView,false);
    f.record(86400,{session:'session-two'});
    f.advance(Math.ceil(threshold)+1);
    assert.equal(f.record(86400,{session:'session-two'})?.countedView,false);
    f.advance(VIEW_DEDUPE_MINUTES*60+1);
    f.record(86400,{session:'session-three'});
    f.advance(Math.ceil(threshold)+1);
    assert.equal(f.record(86400,{session:'session-three'})?.publicViews,2);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM video_views WHERE counted=1').get()?.n,2);
    assert.equal(f.db.prepare('SELECT progress_seconds FROM history WHERE user_id=? AND video_id=?').get('viewer','v')?.progress_seconds,120);
  }finally{f.db.close();}
});

test('identical client session ID does not mutate another viewer or guest session',()=>{
  const f=fixture();
  try{
    f.record(5,{position:5});
    f.advance(10);
    f.record(12,{who:other,position:30});
    f.record(8,{who:null,position:8});
    const rows=f.db.prepare('SELECT user_id,viewer_key,watch_seconds,current_position FROM video_views ORDER BY viewer_key').all().map(row=>({...row}));
    assert.deepEqual(rows,[
      {user_id:null,viewer_key:'anonymous',watch_seconds:5,current_position:8},
      {user_id:'other',viewer_key:'other',watch_seconds:5,current_position:30},
      {user_id:'viewer',viewer_key:'viewer',watch_seconds:5,current_position:5}
    ]);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM history').get()?.n,2);
  }finally{f.db.close();}
});

test('view reports enforce publication, privacy and region policy without writing denied metrics',()=>{
  const f=fixture();
  try{
    for(const id of ['missing','private','draft','regional'])assert.equal(f.record(10,{id}),null);
    assert.equal(f.record(10,{id:'draft',who:owner}),null);
    assert.equal(f.record(10,{id:'regional',who:{...owner,role:'admin'}}),null);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM video_views').get()?.n,0);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM history').get()?.n,0);
    assert.ok(f.record(5,{id:'private',who:owner}));
    assert.ok(f.record(5,{id:'unlisted',who:null}));
    updateVideoRegionRule(f.db,'v','EU','hidden','','admin');
    assert.ok(f.record(5));
  }finally{f.db.close();}
});

test('history failure rolls back the report, credited flag and public counter',()=>{
  const f=fixture();
  try{
    f.record(0);
    f.advance(Math.ceil(thresholdForVideo(120))+1);
    f.db.exec("CREATE TRIGGER reject_history BEFORE UPDATE ON history BEGIN SELECT RAISE(ABORT,'history fixture failure'); END");
    assert.throws(()=>f.record(86400),/history fixture failure/);
    assert.equal(f.db.prepare('SELECT views FROM videos WHERE id=?').get('v')?.views,0);
    const row=f.db.prepare('SELECT watch_seconds,counted,counted_at FROM video_views').get();
    assert.deepEqual({...row},{watch_seconds:0,counted:0,counted_at:null});
    f.db.exec('DROP TRIGGER reject_history');
    assert.equal(f.record(86400)?.countedView,true);
    assert.equal(f.record(86400)?.publicViews,1);
  }finally{f.db.close();}
});

test('separate SQLite connections observe the same credited session and dedupe',()=>{
  const root=mkdtempSync(join(tmpdir(),'neko-view-db-'));
  const a=openDatabase(join(root,'fixture.db'));
  let b:DatabaseSync|undefined;
  try{
    setup(a);b=openDatabase(join(root,'fixture.db'));
    let at=Date.parse(stamp);
    const make=(db:DatabaseSync)=>createViewService({views:createViewRepository(db,playback),uid:randomUUID,clock:()=>at});
    const first=make(a),second=make(b);
    const report={videoId:'v',viewer,viewerKey:'viewer',progress:{sessionId:'session-one',watchSeconds:0,completion:0}};
    first.record(report);
    at+=(Math.ceil(thresholdForVideo(120))+1)*1000;
    const complete={...report,progress:{...report.progress,watchSeconds:86400}};
    assert.equal(second.record(complete)?.countedView,true);
    assert.equal(first.record(complete)?.countedView,false);
    assert.equal(first.record(complete)?.publicViews,1);
  }finally{b?.close();a.close();rmSync(root,{recursive:true,force:true});}
});

test('creator analytics keeps owner-only scope, empty data and credited distinct viewers',()=>{
  const f=fixture();
  try{
    const analytics=createAnalyticsService(createAnalyticsRepository(f.db));
    assert.equal(analytics.read('v','other'),null);
    assert.equal(analytics.read('missing','owner'),null);
    const empty=analytics.read('v','owner')!;
    assert.equal(empty.summary.sessions,0);
    assert.equal(empty.summary.public_views,0);
    assert.equal(empty.summary.avg_completion,0);
    const now=new Date().toISOString();
    const insert=f.db.prepare('INSERT INTO video_views(id,video_id,session_id,viewer_key,watch_seconds,completion,counted,counted_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)');
    insert.run('one','v','session-a','viewer',20,0.2,1,now,now);
    insert.run('two','v','session-b','viewer',40,0.4,1,now,now);
    insert.run('three','v','session-c','other',3,0.025,0,null,now);
    f.db.exec("UPDATE videos SET views=7 WHERE id='v'");
    const data=analytics.read('v','owner')!;
    assert.equal(data.summary.sessions,3);
    assert.equal(data.summary.public_views,7);
    assert.equal(data.summary.credited_viewers,1);
    assert.equal(data.summary.watch_seconds,63);
    assert.equal(data.summary.avg_watch_seconds,21);
    assert.equal(data.daily[0].views,2);
    assert.equal(data.daily[0].viewers,1);
    assert.equal(data.daily[0].watch_seconds,63);
  }finally{f.db.close();}
});

test('channel analytics aggregates only the owner videos and follows',()=>{
  const f=fixture();
  try{
    f.db.prepare('INSERT INTO videos(id,creator_id,title,video_url,published_at,created_at,views) VALUES (?,?,?,?,?,?,?)').run('other-video','other','other','/uploads/other.mp4',stamp,stamp,900);
    f.db.prepare('INSERT INTO follows VALUES (?,?,?)').run('viewer','owner',stamp);
    f.record(5);
    const analytics=createAnalyticsService(createAnalyticsRepository(f.db));
    const owner=analytics.channel('owner');
    assert.equal(owner.totals.videos,5);
    assert.equal(owner.totals.followers,1);
    assert.equal(owner.totals.watch_seconds,5);
    assert.deepEqual(owner.queue,[]);
    const other=analytics.channel('other');
    assert.equal(other.totals.videos,1);
    assert.equal(other.totals.views,900);
    assert.equal(other.totals.watch_seconds,0);
    assert.equal(other.totals.followers,0);
  }finally{f.db.close();}
});
