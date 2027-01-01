import type {DatabaseSync} from 'node:sqlite';
import {inTransaction} from '../../database/transaction.ts';
import {discoveryVideoPredicate,type DiscoveryConfig} from '../../region-router.ts';
import {MIN_QUALITY_PAIRS,type QualitySample} from './quality.ts';
import {reportPeriod} from './period.ts';

export const MAX_SNAPSHOT_VIDEOS=200;
export const MAX_SNAPSHOT_ROWS=10000;
export const SNAPSHOT_TTL_MS=15*60_000;
export const REFRESH_COOLDOWN_MS=60_000;
type Candidate={id:string;creator_id:string;category:string;duration_seconds:number};
type Sample=Candidate&QualitySample;
export type Feature=Candidate&{sample:QualitySample;reference:QualitySample};
export type Snapshot={at:number;status:'ready'|'budget';candidates:number;features:ReadonlyMap<string,Feature>};

/** Bounded, local, credit-time sample; never called from a feed request.
 * No individual viewer keys or session data leave the SQL aggregation. */
export function buildRecommendationSnapshot(db:DatabaseSync,config:DiscoveryConfig,at:number):Snapshot {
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
    for(const target of samples){
      // Independent cohort: exclude target creator, match category and duration.
      const peers=samples.filter(p=>p.creator_id!==target.creator_id&&p.category===target.category
        &&p.duration_seconds>=target.duration_seconds/2&&p.duration_seconds<=target.duration_seconds*2);
      if(peers.length<10||new Set(peers.map(p=>p.creator_id)).size<5)continue;
      let n=0,sessions=0,seconds=0,percentage=0;
      for(const peer of peers){
        n+=peer.viewerVideoPairs;sessions+=peer.creditedSessions;
        seconds+=peer.averageWatchSeconds!*peer.viewerVideoPairs;
        percentage+=peer.averagePercentageViewed!*peer.viewerVideoPairs;
      }
      const baseline={viewerVideoPairs:n,creditedSessions:sessions,averageWatchSeconds:seconds/n,averagePercentageViewed:percentage/n};
      features.set(target.id,{id:target.id,creator_id:target.creator_id,category:target.category,
        duration_seconds:target.duration_seconds,sample:{viewerVideoPairs:target.viewerVideoPairs,creditedSessions:target.creditedSessions,averageWatchSeconds:target.averageWatchSeconds,averagePercentageViewed:target.averagePercentageViewed},reference:baseline});
    }
    return {at,status:'ready',candidates:candidates.length,features};
  });
}
