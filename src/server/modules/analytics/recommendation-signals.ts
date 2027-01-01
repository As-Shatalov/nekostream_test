import type {DatabaseSync} from 'node:sqlite';
import {RETENTION_BINS} from '../../../shared/retention.ts';
import type {ReportPeriod} from './period.ts';

export const MAX_SIGNAL_TRAFFIC_ROWS=10000;
export const MAX_SIGNAL_COVERAGE_ROWS=2000;
export const MIN_SIGNAL_PAIRS=20;
export const MIN_TRAFFIC_PAIRS=100;
export type TrafficSignal={pairs:number;ctr:number;creditRate:number};
export type CoverageSignal={pairs:number;coverage:number};
export type SignalReference={traffic?:TrafficSignal;coverage?:CoverageSignal};
export type SignalData={traffic:Map<string,TrafficSignal>;coverage:Map<string,CoverageSignal>;trafficBudget:boolean;coverageBudget:boolean};

/** Called only inside the snapshot read transaction. No query at feed time.
 * Pair weighting prevents repeated events by one viewer dominating a video.
 * Each optional source has an independent refusal budget, not truncation. */
export function readExtraSignals(db:DatabaseSync,ids:readonly string[],period:ReportPeriod,at:number):SignalData{
  const result:SignalData={traffic:new Map(),coverage:new Map(),trafficBudget:false,coverageBudget:false};
  if(!ids.length)return result;
  const placeholders=ids.map(()=>'?').join(',');
  const mature=new Date(at-24*3600000).toISOString();
  // Mature recommendation impressions, excluding explicitly attributed treatment.
  // Unlabelled traffic is not guaranteed to be pure control; see documentation.
  const trafficWhere=" FROM analytics_impressions i WHERE i.source='recommended' AND (i.experiment_arm IS NULL OR i.experiment_arm='control') AND i.created_at>=? AND i.created_at<?";
  const args=[period.from,mature];
  const count=Number(db.prepare('SELECT COUNT(*) c FROM (SELECT 1'+trafficWhere+' LIMIT ?)').get(...args,MAX_SIGNAL_TRAFFIC_ROWS+1)?.c??0);
  result.trafficBudget=count>MAX_SIGNAL_TRAFFIC_ROWS;
  if(!result.trafficBudget){
    const rows=db.prepare(`WITH pairs AS (
      SELECT i.video_id,i.viewer_key,MAX(CASE WHEN i.clicked_at IS NOT NULL THEN 1 ELSE 0 END) clicked,
        MAX(CASE WHEN i.credited_at IS NOT NULL THEN 1 ELSE 0 END) credited
      ${trafficWhere} AND i.viewer_key<>'' AND i.video_id IN (${placeholders})
      GROUP BY i.video_id,i.viewer_key)
      SELECT video_id,COUNT(*) pairs,AVG(clicked) ctr,AVG(credited) creditRate
      FROM pairs GROUP BY video_id HAVING COUNT(*)>=?`).all(...args,...ids,MIN_TRAFFIC_PAIRS) as ({video_id:string}&TrafficSignal)[];
    for(const {video_id,...signal} of rows)result.traffic.set(video_id,signal);
  }
  // Existing global credit preflight bounds the source rows to 10k. Limit the
  // extra coverage work to 2k sessions × 100 bins (plus validity checks).
  const coverWhere=` FROM video_views vv JOIN video_view_coverage c ON c.view_id=vv.id JOIN videos v ON v.id=vv.video_id
    WHERE vv.counted=1 AND vv.counted_at>=? AND vv.counted_at<? AND vv.viewer_key<>'' AND vv.video_id IN (${placeholders})
    AND c.duration_seconds=v.duration_seconds AND vv.watch_seconds>=0`;
  const coverArgs=[period.from,period.to,...ids];
  const covers=Number(db.prepare('SELECT COUNT(*) c FROM (SELECT 1'+coverWhere+' LIMIT ?)').get(...coverArgs,MAX_SIGNAL_COVERAGE_ROWS+1)?.c??0);
  result.coverageBudget=covers>MAX_SIGNAL_COVERAGE_ROWS;
  if(!result.coverageBudget){
    // Avoid expanding 200k JSON elements into SQLite's intermediate GROUP BY.
    // Materialize at most 2k rows with a strict payload cap, then aggregate
    // pair means in a bounded JS map. No JSON or individual keys are retained
    // by the snapshot. Invalid rows are ignored, never treated as zero.
    const rows=db.prepare(`SELECT vv.video_id,vv.viewer_key,c.bins_json
      ${coverWhere} AND length(c.bins_json)<=1024`).all(...coverArgs) as {video_id:string;viewer_key:string;bins_json:string}[];
    const videos=new Map<string,Map<string,{sum:number;count:number}>>();
    for(const row of rows){
      let bins:unknown;
      try{bins=JSON.parse(row.bins_json);}catch{continue;}
      if(!Array.isArray(bins)||bins.length!==RETENTION_BINS)continue;
      let sum=0,valid=true;
      for(const bin of bins){
        if(typeof bin!=='number'||!Number.isFinite(bin)||bin<0||bin>1){valid=false;break;}
        sum+=bin;
      }
      if(!valid)continue;
      let pairs=videos.get(row.video_id);
      if(!pairs){pairs=new Map();videos.set(row.video_id,pairs);}
      const pair=pairs.get(row.viewer_key)??{sum:0,count:0};
      pair.sum+=sum/RETENTION_BINS;pair.count++;
      pairs.set(row.viewer_key,pair);
    }
    for(const [videoId,pairs] of videos){
      if(pairs.size<MIN_SIGNAL_PAIRS)continue;
      let sum=0;for(const pair of pairs.values())sum+=pair.sum/pair.count;
      result.coverage.set(videoId,{pairs:pairs.size,coverage:sum/pairs.size});
    }
  }
  return result;
}

export function compareExtraSignals(target:SignalReference,reference:SignalReference,quality:number,limit:number){
  let ctr=0,coverage=0;
  if(target.traffic&&reference.traffic){
    const t=target.traffic,r=reference.traffic;
    const delta=t.ctr-r.ctr;
    // Positive CTR alone never boosts: watch-quality and credited-pair rate
    // must also be at least neutral. Negative signal is bounded.
    if(delta<=0||(quality>0&&t.creditRate>=r.creditRate))
      ctr=limit*.20*delta*t.pairs/(t.pairs+200);
  }
  if(target.coverage&&reference.coverage){
    const t=target.coverage,r=reference.coverage;
    coverage=limit*.20*(t.coverage-r.coverage)*t.pairs/(t.pairs+50);
  }
  return {ctr,coverage};
}

/** Soft diversity for first ten positions only; never removes a candidate.
 * Only promote an alternative within a small absolute score gap. */
export function diversifyTop<T extends {creator_id:string;recommendation_score:number}>(ranked:readonly T[],maxGap:number):T[]{
  const result=[...ranked],counts=new Map<string,number>();
  for(let i=0;i<Math.min(10,result.length);i++){
    const current=result[i];
    if((counts.get(current.creator_id)??0)>=2){
      const index=result.findIndex((v,j)=>j>i&&(counts.get(v.creator_id)??0)<2&&current.recommendation_score-v.recommendation_score<=maxGap);
      if(index>=0){const [alternative]=result.splice(index,1);result.splice(i,0,alternative);}
    }
    const creator=result[i].creator_id;counts.set(creator,(counts.get(creator)??0)+1);
  }
  return result;
}
