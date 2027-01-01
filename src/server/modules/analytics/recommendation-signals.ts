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
  // extra JSON expansion to 2k sessions × 100 bins (plus validity checks).
  const coverWhere=` FROM video_views vv JOIN video_view_coverage c ON c.view_id=vv.id JOIN videos v ON v.id=vv.video_id
    WHERE vv.counted=1 AND vv.counted_at>=? AND vv.counted_at<? AND vv.viewer_key<>'' AND vv.video_id IN (${placeholders})
    AND c.duration_seconds=v.duration_seconds AND vv.watch_seconds>=0`;
  const coverArgs=[period.from,period.to,...ids];
  const covers=Number(db.prepare('SELECT COUNT(*) c FROM (SELECT 1'+coverWhere+' LIMIT ?)').get(...coverArgs,MAX_SIGNAL_COVERAGE_ROWS+1)?.c??0);
  result.coverageBudget=covers>MAX_SIGNAL_COVERAGE_ROWS;
  if(!result.coverageBudget){
    const rows=db.prepare(`WITH sessions AS (
      SELECT vv.id,vv.video_id,vv.viewer_key,AVG(CAST(j.value AS REAL)) coverage
      ${coverWhere.replace(' WHERE ',` CROSS JOIN json_each(CASE WHEN length(c.bins_json)<=1024 AND json_valid(c.bins_json) THEN c.bins_json ELSE '[]' END) j WHERE `)}
      AND CASE WHEN json_valid(c.bins_json) THEN json_type(c.bins_json)='array' AND json_array_length(c.bins_json)=${RETENTION_BINS} ELSE 0 END
      GROUP BY vv.id HAVING COUNT(*)=${RETENTION_BINS}
        AND SUM(CASE WHEN j.type IN ('real','integer') AND j.value>=0 AND j.value<=1 THEN 1 ELSE 0 END)=${RETENTION_BINS}
    ), pairs AS (
      SELECT video_id,viewer_key,AVG(coverage) coverage FROM sessions GROUP BY video_id,viewer_key
    )
    SELECT video_id,COUNT(*) pairs,AVG(coverage) coverage FROM pairs GROUP BY video_id HAVING COUNT(*)>=?`)
      .all(...coverArgs,MIN_SIGNAL_PAIRS) as ({video_id:string}&CoverageSignal)[];
    for(const {video_id,...signal} of rows)result.coverage.set(video_id,signal);
  }
  return result;
}

export function compareExtraSignals(target:SignalReference,reference:SignalReference,quality:number,limit:number){
  let ctr=0,coverage=0;
  if(target.traffic&&reference.traffic){
    const t=target.traffic,r=reference.traffic;
    const delta=t.ctr-r.ctr;
    // Positive CTR alone never boosts: watch-quality and post-click credit
    // conversion must also be at least neutral. Negative signal is bounded.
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
