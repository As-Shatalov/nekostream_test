import type {DatabaseSync} from 'node:sqlite';
import {RETENTION_BINS} from '../../../shared/retention.ts';
import type {ReportPeriod} from './period.ts';
export const RETENTION_SAMPLE_LIMIT=5000;
export type RetentionReport={sampleSessions:number;sampleLimited:boolean;durationSeconds:number;averageCoveragePercent:number|null;points:{percent:number;coveragePercent:number}[]};
export function readRetention(db:DatabaseSync,videoId:string,period:ReportPeriod):RetentionReport{
  const duration=Number(db.prepare('SELECT duration_seconds FROM videos WHERE id=?').get(videoId)?.duration_seconds??0);
  // Only measured sessions with the current duration; old sessions remain unknown.
  const totals=new Float64Array(RETENTION_BINS);
  let sampleSessions=0,seen=0,sampleLimited=false;
  // Bounded keyset pages: compatible with Node 22.12, without materializing
  // 5001 JSON rows in JS or holding an unclosed native cursor.
  const base=`SELECT c.bins_json,vv.created_at,vv.id FROM video_views vv JOIN video_view_coverage c ON c.view_id=vv.id
    WHERE vv.video_id=? AND vv.created_at>=? AND vv.created_at<? AND c.duration_seconds=?`;
  const order=' ORDER BY vv.created_at DESC,vv.id DESC LIMIT ?';
  const first=db.prepare(base+order);
  const next=db.prepare(base+' AND (vv.created_at,vv.id)<(?,?)'+order);
  type Row={bins_json:string;created_at:string;id:string};
  let cursor:Row|undefined;
  const pageSize=128;
  while(seen<=RETENTION_SAMPLE_LIMIT){
    const limit=Math.min(pageSize,RETENTION_SAMPLE_LIMIT+1-seen);
    const rows=(cursor?next.all(videoId,period.from,period.to,duration,cursor.created_at,cursor.id,limit):first.all(videoId,period.from,period.to,duration,limit)) as Row[];
    if(!rows.length)break;
    for(const row of rows){
      if(++seen>RETENTION_SAMPLE_LIMIT){sampleLimited=true;break;}
      if(row.bins_json.length>1024)continue;
      let bins:unknown;
      try{bins=JSON.parse(row.bins_json);}catch{continue;}
      if(!Array.isArray(bins)||bins.length!==RETENTION_BINS||bins.some(n=>typeof n!=='number'||!Number.isFinite(n)||n<0||n>1))continue;
      for(let i=0;i<RETENTION_BINS;i++)totals[i]+=bins[i];
      sampleSessions++;
    }
    cursor=rows.at(-1);
    if(sampleLimited||rows.length<limit)break;
  }
  return {sampleSessions,sampleLimited,durationSeconds:duration,
    averageCoveragePercent:sampleSessions?totals.reduce((a,b)=>a+b,0)/sampleSessions:null,
    points:sampleSessions?Array.from(totals,(n,i)=>({percent:i+1,coveragePercent:n/sampleSessions*100})):[]};
}
