import {previewWatchQualityAdjustment} from '../src/server/modules/videos/recommendations.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {createReportingRepository} from '../src/server/modules/analytics/repository.ts';
import {createReportingService} from '../src/server/modules/analytics/service.ts';
import {parseReportDays,reportPeriod} from '../src/server/modules/analytics/period.ts';

const now='2026-03-01T12:00:00.000Z',at=Date.parse(now);
function fixture(){
  const db=openDatabase(':memory:');initializeSchema(db);
  for(const id of ['owner','other'])db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run(id,id+'@example.test',id,id,'hash',now);
  for(const [id,owner,duration] of [['a','owner',100],['b','owner',100],['unknown','owner',0],['foreign','other',100]] as const)db.prepare('INSERT INTO videos(id,creator_id,title,video_url,duration_seconds,views,published_at,created_at) VALUES (?,?,?,?,?,?,?,?)').run(id,owner,id,'/uploads/'+id+'.mp4',duration,999,now,now);
  function session(id:string,video:string,key:string,start:string,credit:string|null,seconds:number,completion:number){
    db.prepare('INSERT INTO video_views(id,video_id,session_id,viewer_key,created_at,counted,counted_at,watch_seconds,completion) VALUES (?,?,?,?,?,?,?,?,?)').run(id,video,id,key,start,credit?1:0,credit,seconds,completion);
  }
  return {db,session,service:createReportingService(createReportingRepository(db),()=>at)};
}
const t=(day:string)=>day+'T00:00:00.000Z';
test('periods use UTC calendar days and exclusive end, including leap day',()=>{
  const p=reportPeriod(7,Date.parse('2024-03-01T13:00:00.000Z'));
  assert.equal(p.from,'2024-02-24T00:00:00.000Z');
  assert.equal(p.to,'2024-03-01T13:00:00.000Z');
  assert.equal(p.dates.length,7);assert.ok(p.dates.includes('2024-02-29'));
  assert.equal(parseReportDays(undefined),28);
  for(const invalid of ['0','91','7.0',' 7',7,['7'],{},'all'])assert.equal(parseReportDays(invalid),null);
  for(const days of [7,28,90] as const)assert.equal(reportPeriod(days,at).dates.length,days);
});
test('credit counts and session snapshots use separate timestamps and exclude future events',()=>{
  const f=fixture();try{
    f.session('old','a','key1',t('2026-02-22'),t('2026-02-23'),40,.4);
    f.session('first','a','key1',t('2026-02-23'),t('2026-02-23'),20,.2);
    f.session('second','b','key1',t('2026-02-24'),t('2026-02-24'),60,.6);
    f.session('uncredited','a','key2',t('2026-02-25'),null,4,.04);
    f.session('future','a','key3',now,now,10,.1);
    f.session('foreign','foreign','key4',t('2026-02-23'),t('2026-02-23'),90,.9);
    const r=f.service.report({ownerId:'owner'},7)!;
    assert.equal(r.summary.creditedViews,3);
    assert.equal(r.summary.distinctViewerKeys,1);
    assert.equal(r.summary.startedSessions,3);
    assert.equal(r.summary.watchSecondsForStartedSessions,84);
    assert.equal(r.summary.averageWatchSeconds,28);
    assert.equal(r.summary.completionSamples,3);
    assert.ok(Math.abs(r.summary.estimatedCompletion!-(.2+.6+.04)/3)<1e-10);
    assert.deepEqual(r.daily[0],{day:'2026-02-23',creditedViews:2,distinctViewerKeys:1,startedSessions:1,watchSecondsForStartedSessions:20});
    assert.equal(r.daily[6].creditedViews,0);
    assert.equal(r.daily.reduce((s,d)=>s+d.creditedViews,0),3);
    assert.equal(r.daily.reduce((s,d)=>s+d.distinctViewerKeys,0),2);
    assert.deepEqual(r.topVideos.map(v=>[v.id,v.creditedViews]),[['a',2],['b',1]]);
    assert.equal(r.definitions.watchTime,'cumulative_session_snapshot');
  }finally{f.db.close();}
});
test('report is owner scoped even for private videos and unknown IDs',()=>{
  const f=fixture();try{
    f.db.exec("UPDATE videos SET visibility='private' WHERE id='a'");
    f.session('own','a','key',t('2026-02-23'),t('2026-02-23'),10,.1);
    f.session('foreign','foreign','key',t('2026-02-23'),t('2026-02-23'),10,.1);
    assert.equal(f.service.report({ownerId:'other',videoId:'a'},7),null);
    assert.equal(f.service.report({ownerId:'owner',videoId:'missing'},7),null);
    const report=f.service.report({ownerId:'owner',videoId:'a'},7)!;
    assert.equal(report.summary.creditedViews,1);
    assert.deepEqual(report.topVideos,[]);
    assert.deepEqual(report.scope,{kind:'video',videoId:'a'});
    assert.equal(f.service.report({ownerId:'other'},7)?.summary.creditedViews,1);
  }finally{f.db.close();}
});
test('empty reports have zero-filled calendar days and null averages, not fabricated measurements',()=>{
  const f=fixture();try{
    const report=f.service.report({ownerId:'owner'},90)!;
    assert.equal(report.daily.length,90);
    assert.ok(report.daily.every(d=>d.creditedViews===0&&d.startedSessions===0));
    assert.deepEqual(report.summary,{creditedViews:0,distinctViewerKeys:0,startedSessions:0,watchSecondsForStartedSessions:0,averageWatchSeconds:null,estimatedCompletion:null,completionSamples:0});
    assert.deepEqual(report.topVideos,[]);
  }finally{f.db.close();}
});
test('blank viewer identities and unknown durations do not inflate audience or completion samples',()=>{
  const f=fixture();try{
    f.session('blank','a','',t('2026-02-23'),t('2026-02-23'),10,.1);
    f.session('unknown','unknown','key',t('2026-02-23'),t('2026-02-23'),20,0);
    const report=f.service.report({ownerId:'owner'},7)!;
    assert.equal(report.summary.creditedViews,2);
    assert.equal(report.summary.distinctViewerKeys,1);
    assert.equal(report.summary.completionSamples,1);
    assert.equal(report.summary.estimatedCompletion,.1);
    assert.equal(f.service.report({ownerId:'owner',videoId:'unknown'},7)?.summary.estimatedCompletion,null);
  }finally{f.db.close();}
});
test('different periods include older credits and keep current public counter separate',()=>{
  const f=fixture();try{
    f.session('older','a','one',t('2026-02-01'),t('2026-02-01'),20,.2);
    f.session('recent','a','two',t('2026-02-28'),t('2026-02-28'),30,.3);
    assert.equal(f.service.report({ownerId:'owner'},7)?.summary.creditedViews,1);
    assert.equal(f.service.report({ownerId:'owner'},28)?.summary.creditedViews,1);
    assert.equal(f.service.report({ownerId:'owner'},90)?.summary.creditedViews,2);
    assert.equal(f.db.prepare("SELECT views FROM videos WHERE id='a'").get()?.views,999);
  }finally{f.db.close();}
});

test('watch quality uses one equally weighted viewer-video pair and the same credited cohort',()=>{
  const f=fixture();try{
    f.session('repeat-1','a','key1',t('2026-02-23'),t('2026-02-23'),20,.2);
    f.session('repeat-2','a','key1',t('2026-02-24'),t('2026-02-24'),100,1);
    f.session('second-key','a','key2',t('2026-02-24'),t('2026-02-24'),140,1);
    f.session('other-video','b','key1',t('2026-02-24'),t('2026-02-24'),40,.4);
    f.session('uncounted','a','key3',t('2026-02-25'),null,95,.95);
    f.session('empty-key','a','',t('2026-02-25'),t('2026-02-25'),100,1);
    f.session('unknown-duration','unknown','key3',t('2026-02-25'),t('2026-02-25'),50,0);
    const video=f.service.report({ownerId:'owner',videoId:'a'},7)!;
    assert.deepEqual(video.quality.overall,{viewerVideoPairs:2,creditedSessions:3,averageWatchSeconds:100,averagePercentageViewed:80});
    assert.equal(video.recommendationSignal?.sufficient,false);
    assert.equal(video.recommendationSignal?.averagePercentageViewed,null);
    assert.equal(video.quality.durationBands.find(b=>b.band==='1_to_5min')?.viewerVideoPairs,2);
    const channel=f.service.report({ownerId:'owner'},7)!;
    assert.equal(channel.quality.overall.viewerVideoPairs,3);
    assert.equal(channel.quality.overall.creditedSessions,4);
    assert.ok(Math.abs(channel.quality.overall.averagePercentageViewed!-200/3)<1e-10);
    assert.equal(channel.recommendationSignal,null);
  }finally{f.db.close();}
});
test('quality sample requires enough distinct pairs; empty data is unknown',()=>{
  const f=fixture();try{
    assert.equal(f.service.report({ownerId:'owner'},7)?.quality.overall.averagePercentageViewed,null);
    for(let i=0;i<19;i++)f.session('q'+i,'a','k'+i,t('2026-02-23'),t('2026-02-23'),50,.5);
    assert.equal(f.service.report({ownerId:'owner',videoId:'a'},7)?.recommendationSignal?.sufficient,false);
    f.session('q19','a','k19',t('2026-02-23'),t('2026-02-23'),50,.5);
    const signal=f.service.report({ownerId:'owner',videoId:'a'},7)?.recommendationSignal;
    assert.deepEqual(signal,{version:'watch-quality-v1',mode:'offline-preview',minimumPairs:20,sufficient:true,averageWatchSeconds:50,averagePercentageViewed:50});
  }finally{f.db.close();}
});
test('platform report shares definitions, deduplicates audience across owners and returns no video titles',()=>{
  const f=fixture();try{
    f.session('local','a','same',t('2026-02-23'),t('2026-02-23'),20,.2);
    f.session('other','foreign','same',t('2026-02-23'),t('2026-02-23'),80,.8);
    const author=f.service.report({ownerId:'owner'},7)!;
    const platform=f.service.report({platform:true},7)!;
    assert.equal(author.summary.creditedViews,1);
    assert.equal(platform.scope.kind,'platform');
    assert.equal(platform.summary.creditedViews,2);
    assert.equal(platform.summary.distinctViewerKeys,1);
    assert.equal(platform.quality.overall.viewerVideoPairs,2);
    assert.equal(platform.quality.overall.averagePercentageViewed,50);
    assert.deepEqual(platform.topVideos,[]);
    assert.equal(platform.recommendationSignal,null);
    assert.ok(!JSON.stringify(platform).includes('"same"'));
  }finally{f.db.close();}
});

test('experimental recommendation comparison is neutral without evidence and bounded in either direction',()=>{
  const base={viewerVideoPairs:100,creditedSessions:100,averageWatchSeconds:50,averagePercentageViewed:50};
  assert.equal(previewWatchQualityAdjustment(base,base),0);
  assert.equal(previewWatchQualityAdjustment({...base,viewerVideoPairs:19},base),0);
  assert.equal(previewWatchQualityAdjustment(base,{...base,viewerVideoPairs:99}),0);
  assert.equal(previewWatchQualityAdjustment({...base,averagePercentageViewed:null},base),0);
  assert.equal(previewWatchQualityAdjustment({...base,averageWatchSeconds:Infinity},base),0);
  const high=previewWatchQualityAdjustment({...base,averageWatchSeconds:100,averagePercentageViewed:100},base);
  const low=previewWatchQualityAdjustment({...base,averageWatchSeconds:10,averagePercentageViewed:10},base);
  assert.ok(high>0&&high<=.25);assert.ok(low<0&&low>=-.25);
});
