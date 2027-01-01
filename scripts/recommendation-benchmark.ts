import {performance} from 'node:perf_hooks';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {buildRecommendationSnapshot} from '../src/server/modules/analytics/recommendation-snapshot.ts';
import {createRecommendationIntegration,experimentBucket} from '../src/server/modules/analytics/recommendation-integration.ts';
import {createExperimentStore} from '../src/server/modules/videos/experiment-store.ts';
import {DEFAULT_RECOMMENDATIONS} from '../src/server/region-policy.ts';
import type {Video} from '../src/server/modules/videos/types.ts';
const rounds=Number(process.argv[2]??10);
if(!Number.isInteger(rounds)||rounds<1||rounds>100)throw Error('rounds: 1..100');
const db=openDatabase(':memory:'),at=Date.parse('2026-03-03T10:00:00Z'),stamp=new Date(at-2*86400000).toISOString(),config={enabled:false,region:'GLOBAL' as const};
const mem=()=>{global.gc?.();const m=process.memoryUsage();return {rss:m.rss,heap:m.heapUsed};};
const stats=(a:number[])=>{a.sort((x,y)=>x-y);return {p50:a[Math.floor(a.length/2)],p95:a[Math.ceil(a.length*.95)-1]};};
try{
  initializeSchema(db);
  const user=db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)');
  const video=db.prepare('INSERT INTO videos(id,creator_id,title,video_url,category,duration_seconds,published_at,created_at) VALUES (?,?,?,?,?,?,?,?)');
  const view=db.prepare("INSERT INTO video_views(id,video_id,session_id,viewer_key,created_at,counted,counted_at,watch_seconds) VALUES (?,?,?,?,?,1,?,?)");
  const cover=db.prepare('INSERT INTO video_view_coverage(view_id,duration_seconds,bins_json) VALUES (?,100,?)');
  const imp=db.prepare("INSERT INTO analytics_impressions(id,video_id,viewer_key,source,created_at,clicked_at) VALUES (?,?,?,'recommended',?,?)");
  const bins=JSON.stringify(Array.from({length:100},(_,i)=>i<50?1:0));
  db.exec('BEGIN');
  for(let i=0;i<10;i++)user.run('u'+i,'u'+i+'@test','u'+i,'u'+i,'hash',stamp);
  for(let i=0;i<200;i++){
    const id='v'+i;video.run(id,'u'+i%10,id,'/uploads/'+id+'.mp4','Art',100,stamp,stamp);
    for(let j=0;j<50;j++){const s=id+'s'+j;view.run(s,id,s,'viewer'+j,stamp,stamp,i%2?40:60);if(i<40)cover.run(s,bins);}
    if(i<100)for(let j=0;j<100;j++)imp.run(id+'i'+j,id,'viewer'+j,stamp,j<30?stamp:null);
  }
  db.exec('COMMIT');
  const store=createExperimentStore(db,()=>{});store.update('GLOBAL',0,{mode:'preview',absoluteWeight:.5,maxAdjustment:.25},'admin');
  const context={affinities:new Set<string>(),followedCreators:new Set<string>(),weights:DEFAULT_RECOMMENDATIONS};
  const rows=db.prepare('SELECT * FROM videos ORDER BY id LIMIT 80').all().map(v=>({...v,tags:[]})) as unknown as Video[];
  const viewer={id:Array.from({length:1000},(_,i)=>'a'+i).find(id=>experimentBucket(id)<10)!};
  buildRecommendationSnapshot(db,config,at,true);
  const baseline=mem(),cpu=process.cpuUsage(),v1:number[]=[],v2:number[]=[],ranking:number[]=[];
  let peak=baseline.rss;
  for(let i=0;i<rounds;i++){
    let start=performance.now();const old=buildRecommendationSnapshot(db,config,at);v1.push(performance.now()-start);
    start=performance.now();const next=buildRecommendationSnapshot(db,config,at,true);v2.push(performance.now()-start);
    if(old.features.size!==200||next.features.size!==200||next.extra?.trafficVideos!==100||next.extra?.coverageVideos!==40)throw Error('incorrect snapshot totals');
    peak=Math.max(peak,process.memoryUsage.rss());
  }
  const integration=createRecommendationIntegration(db,config,()=>at,store);
  integration.update({mode:'experimental',weight:1,experimentPercent:10,enhancedSignals:true},()=>{});integration.refresh();
  for(let i=0;i<rounds*100;i++){const start=performance.now();const ranked=integration.rank(rows,context,viewer,at);ranking.push(performance.now()-start);if(ranked.length!==80)throw Error('incorrect rank count');}
  const elapsedCpu=process.cpuUsage(cpu);
  console.log('RECOMMENDATION_BENCH '+JSON.stringify({rounds,videoRows:200,creditedRows:10000,trafficRows:10000,coverageRows:2000,v1SnapshotMs:stats(v1),v2SnapshotMs:stats(v2),v2RankMs:stats(ranking),cpuMicroseconds:elapsedCpu,baseline,after:mem(),observedRssBytes:peak}));
}finally{db.close();}
