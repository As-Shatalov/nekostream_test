import type {DatabaseSync} from 'node:sqlite';
import {RETENTION_BINS} from '../../../shared/retention.ts';
import type {ReportPeriod} from './period.ts';
export const RETENTION_SAMPLE_LIMIT=5000;
export type RetentionReport={sampleSessions:number;sampleLimited:boolean;durationSeconds:number;averageCoveragePercent:number|null;points:{percent:number;coveragePercent:number}[]};
export function readRetention(db:DatabaseSync,videoId:string,period:ReportPeriod):RetentionReport{
  const duration=Number(db.prepare('SELECT duration_seconds FROM videos WHERE id=?').get(videoId)?.duration_seconds??0);
  // Only measured sessions with the current duration; old sessions remain unknown.
  const rows=db.prepare(`SELECT c.bins_json FROM video_view_coverage c JOIN video_views vv ON vv.id=c.view_id
    WHERE vv.video_id=? AND vv.created_at>=? AND vv.created_at<? AND c.duration_seconds=?
    ORDER BY vv.created_at DESC,vv.id DESC LIMIT ?`).all(videoId,period.from,period.to,duration,RETENTION_SAMPLE_LIMIT+1) as {bins_json:string}[];
  const totals=Array<number>(RETENTION_BINS).fill(0);
  let sampleSessions=0;
  for(const row of rows.slice(0,RETENTION_SAMPLE_LIMIT)){
    let bins:unknown;
    try{bins=JSON.parse(row.bins_json);}catch{continue;}
    if(!Array.isArray(bins)||bins.length!==RETENTION_BINS||bins.some(n=>typeof n!=='number'||!Number.isFinite(n)||n<0||n>1))continue;
    bins.forEach((n,i)=>totals[i]+=n);sampleSessions++;
  }
  return {sampleSessions,sampleLimited:rows.length>RETENTION_SAMPLE_LIMIT,durationSeconds:duration,
    averageCoveragePercent:sampleSessions?totals.reduce((a,b)=>a+b,0)/sampleSessions:null,
    points:sampleSessions?totals.map((n,i)=>({percent:i+1,coveragePercent:n/sampleSessions*100})):[]};
}
