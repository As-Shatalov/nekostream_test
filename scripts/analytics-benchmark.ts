import {mkdtempSync,rmSync,statSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {createReportingRepository} from '../src/server/modules/analytics/repository.ts';
import {createReportingService} from '../src/server/modules/analytics/service.ts';
import {createCoverageTracker,COVERAGE_BUFFER_BYTES} from '../src/shared/retention.ts';
import {MAX_REPORT_ROWS} from '../src/server/modules/analytics/budget.ts';

const rows=Number(process.argv[2]??10000),rounds=Number(process.argv[3]??20);
if(!Number.isInteger(rows)||rows<1||rows>MAX_REPORT_ROWS||!Number.isInteger(rounds)||rounds<1||rounds>100)throw new Error('Usage: npm run benchmark:analytics -- [1..50000 rows] [1..100 rounds]');
const root=mkdtempSync(join(tmpdir(),'neko-analytics-bench-'));
const path=join(root,'bench.sqlite');
const db=openDatabase(path);
const stamp='2026-03-01T10:00:00.000Z';
const mb=(n:number)=>Math.round(n/1048576*100)/100;
function memory(){
  global.gc?.();
  const m=process.memoryUsage();
  return {rssMiB:mb(m.rss),heapUsedMiB:mb(m.heapUsed),externalMiB:mb(m.external),arrayBuffersMiB:mb(m.arrayBuffers)};
}
try{
  initializeSchema(db);
  db.prepare("INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES ('owner','bench@example.test','bench','Bench','hash',?)").run(stamp);
  db.prepare("INSERT INTO videos(id,creator_id,title,video_url,duration_seconds,published_at,created_at) VALUES ('v','owner','Bench','/uploads/v.mp4',100,?,?)").run(stamp,stamp);
  const session=db.prepare("INSERT INTO video_views(id,video_id,session_id,viewer_key,created_at,counted,counted_at,watch_seconds,completion) VALUES (?,'v',?,?,?,1,?,50,.5)");
  const cover=db.prepare('INSERT INTO video_view_coverage(view_id,duration_seconds,bins_json) VALUES (?,100,?)');
  const bins=JSON.stringify(Array.from({length:100},(_,i)=>i<50?1:0));
  db.exec('BEGIN');
  for(let i=0;i<rows;i++){
    const id='s'+String(i).padStart(6,'0');
    session.run(id,id,'viewer-'+i,stamp,stamp);cover.run(id,bins);
  }
  db.exec('COMMIT');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const report=createReportingService(createReportingRepository(db),()=>Date.parse(stamp)+1);
  const scope={ownerId:'owner',videoId:'v'};
  for(let i=0;i<3;i++)report.report(scope,28);
  const baseline=memory(),samples:number[]=[];
  let observedRss=process.memoryUsage.rss();
  for(let i=0;i<rounds;i++){
    const start=performance.now();
    const result=report.report(scope,28);
    samples.push(performance.now()-start);
    if(result?.summary.creditedViews!==rows)throw new Error('Incorrect report totals');
    observedRss=Math.max(observedRss,process.memoryUsage.rss());
  }
  const after=memory();
  samples.sort((a,b)=>a-b);
  const tracker=createCoverageTracker();
  const start=performance.now();
  for(let i=0;i<100000;i++){const pos=(i%10000)/100;tracker.add(pos,Math.min(100,pos+.01),100);}
  const clientMs=performance.now()-start;
  const snapshot=tracker.snapshot();
  console.log('ANALYTICS_BENCH '+JSON.stringify({
    node:process.version,rows,rounds,gcExposed:typeof global.gc==='function',databaseMiB:mb(statSync(path).size),
    walMiB:existsSync(path+'-wal')?mb(statSync(path+'-wal').size):0,
    baseline,after,heapChangeMiB:Math.round((after.heapUsedMiB-baseline.heapUsedMiB)*100)/100,
    observedRssMiB:mb(observedRss),reportMedianMs:Math.round(samples[Math.floor(samples.length/2)]*10)/10,
    reportP95Ms:Math.round(samples[Math.ceil(samples.length*.95)-1]*10)/10,
    clientBufferBytes:COVERAGE_BUFFER_BYTES,client100kUpdatesMs:Math.round(clientMs*10)/10,clientPayloadBytes:Buffer.byteLength(JSON.stringify(snapshot))
  }));
}finally{db.close();rmSync(root,{recursive:true,force:true});}
