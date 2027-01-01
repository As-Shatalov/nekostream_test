import type {DatabaseSync} from 'node:sqlite';
import {inTransaction} from '../../database/transaction.ts';
import {discoveryVideoPredicate,type DiscoveryConfig} from '../../region-router.ts';
import {MIN_QUALITY_PAIRS,type QualitySample} from './quality.ts';
import {reportPeriod} from './period.ts';
import {readExtraSignals,type SignalReference} from './recommendation-signals.ts';

export const MAX_SNAPSHOT_VIDEOS=200;
export const MAX_SNAPSHOT_ROWS=10000;
export const SNAPSHOT_TTL_MS=15*60_000;
export const REFRESH_COOLDOWN_MS=60_000;
type Candidate={id:string;creator_id:string;category:string;duration_seconds:number};
type Sample=Candidate&QualitySample;
export type Feature=Candidate&{sample:QualitySample;reference:QualitySample;extra?:{target:SignalReference;reference:SignalReference}};
export type Snapshot={at:number;status:'ready'|'budget';candidates:number;features:ReadonlyMap<string,Feature>;extra?:{trafficVideos:number;coverageVideos:number;trafficBudget:boolean;coverageBudget:boolean;eligible:ReadonlySet<string>}};

/** Bounded, local, credit-time sample; never called from a feed request.
 * No individual viewer keys or session data leave the SQL aggregation. */
export function buildRecommendationSnapshot(db:DatabaseSync,config:DiscoveryConfig,at:number,enhanced=false):Snapshot {
  return inTransaction(db,'read',()=>{
    const period=reportPeriod(28,at);
    // Global preflight intentionally fails closed rather than sampling a biased
    // subset of credited sessions. Uses idx_views_report_credit.
    const count=Number(db.prepare(`SELECT COUNT(*) c FROM (
      SELECT 1 FROM video_views WHERE counted=1 AND counted_at>=? AND counted_at<? LIMIT ?
    )`).get(period.from,period.to,MAX_SNAPSHOT_ROWS+1)?.c??0);
    if(count>MAX_SNAPSHOT_ROWS)return {at,status:'budget',candidates:0,features:new Map()};
    const candidates=db.prepare(`SELECT v.id,v.creator_id,v.category,v.duration_seconds FROM videos v
      WHERE v.status='published' AND v.visibility='public' AND v.moderation_state='active'
      AND v.duration_seconds>0 AND (${discoveryVideoPredicate(config)})
      ORDER BY v.published_at DESC,v.id DESC LIMIT ?`).all(MAX_SNAPSHOT_VIDEOS) as Candidate[];
    const features=new Map<string,Feature>();
    if(!candidates.length)return {at,status:'ready',candidates:0,features};
    const ids=candidates.map(v=>v.id);
    const signals=enhanced?readExtraSignals(db,ids,period,at):undefined;
    const samples=db.prepare(`WITH pairs AS (
      SELECT vv.video_id,vv.viewer_key,COUNT(*) sessions,AVG(vv.watch_seconds) seconds,
      AVG(MIN(100.0,100.0*vv.watch_seconds/v.duration_seconds)) percentage
      FROM video_views vv JOIN videos v ON v.id=vv.video_id
      WHERE vv.counted=1 AND vv.counted_at>=? AND vv.counted_at<? AND vv.viewer_key<>''
        AND vv.watch_seconds>=0 AND vv.video_id IN (${ids.map(()=>'?').join(',')})
      GROUP BY vv.video_id,vv.viewer_key
    )
    SELECT v.id,v.creator_id,v.category,v.duration_seconds,COUNT(*) viewerVideoPairs,
      SUM(p.sessions) creditedSessions,AVG(p.seconds) averageWatchSeconds,AVG(p.percentage) averagePercentageViewed
      FROM pairs p JOIN videos v ON v.id=p.video_id GROUP BY v.id HAVING COUNT(*)>=?`)
      .all(period.from,period.to,...ids,MIN_QUALITY_PAIRS) as Sample[];
    const categories=new Map<string,Sample[]>();
    for(const sample of samples){const group=categories.get(sample.category);if(group)group.push(sample);else categories.set(sample.category,[sample]);}
    for(const target of samples){
      // One pass over matching category, no per-target peer arrays.
      const creators=new Set<string>(),trafficCreators=signals?new Set<string>():undefined,coverageCreators=signals?new Set<string>():undefined;
      let peers=0,n=0,sessions=0,seconds=0,percentage=0,tn=0,tc=0,tv=0,tp=0,cn=0,cp=0,cv=0;
      for(const peer of categories.get(target.category)??[]){
        if(peer.creator_id===target.creator_id||peer.duration_seconds<target.duration_seconds/2||peer.duration_seconds>target.duration_seconds*2)continue;
        peers++;creators.add(peer.creator_id);
        const t=signals?.traffic.get(peer.id),c=signals?.coverage.get(peer.id);
        if(t){tn+=t.pairs;tc+=t.ctr*t.pairs;tv+=t.creditRate*t.pairs;tp++;trafficCreators?.add(peer.creator_id);}
        if(c){cn+=c.pairs;cv+=c.coverage*c.pairs;cp++;coverageCreators?.add(peer.creator_id);}
        n+=peer.viewerVideoPairs;sessions+=peer.creditedSessions;
        seconds+=peer.averageWatchSeconds!*peer.viewerVideoPairs;
        percentage+=peer.averagePercentageViewed!*peer.viewerVideoPairs;
      }
      if(peers<10||creators.size<5)continue;
      const baseline={viewerVideoPairs:n,creditedSessions:sessions,averageWatchSeconds:seconds/n,averagePercentageViewed:percentage/n};
      features.set(target.id,{id:target.id,creator_id:target.creator_id,category:target.category,
        duration_seconds:target.duration_seconds,sample:{viewerVideoPairs:target.viewerVideoPairs,creditedSessions:target.creditedSessions,averageWatchSeconds:target.averageWatchSeconds,averagePercentageViewed:target.averagePercentageViewed},reference:baseline,...(signals?{extra:{target:{traffic:signals.traffic.get(target.id),coverage:signals.coverage.get(target.id)},reference:{
          ...(tp>=10&&(trafficCreators?.size??0)>=5&&tn>=1000?{traffic:{pairs:tn,ctr:tc/tn,creditRate:tv/tn}}:{}),
          ...(cp>=10&&(coverageCreators?.size??0)>=5&&cn>=200?{coverage:{pairs:cn,coverage:cv/cn}}:{})}}}:{})});
    }
    return {at,status:'ready',candidates:candidates.length,features,...(signals?{extra:{trafficVideos:signals.traffic.size,coverageVideos:signals.coverage.size,trafficBudget:signals.trafficBudget,coverageBudget:signals.coverageBudget,eligible:new Set(ids)}}:{})};
  });
}
