import type {DatabaseSync} from 'node:sqlite';
import {discoveryVideoPredicate,type DiscoveryConfig} from '../../region-router.ts';
import {MIN_QUALITY_PAIRS,type QualitySample} from './quality.ts';
import type {ReportPeriod} from './period.ts';

export const MAX_COMPARISON_VIDEOS=100;
export const MIN_OWN_VIDEOS=3;
export const MIN_PEER_VIDEOS=10;
export const MIN_PEER_CREATORS=5;
export type ComparisonGroup={
  kind:'own'|'peers';status:'ready'|'insufficient'|'budget'|'ineligible';
  videoCount:number|null;sample:QualitySample|null;
};
export type ComparisonReport={category:string;minDuration:number;maxDuration:number;groups:ComparisonGroup[]};
const unavailable=(kind:ComparisonGroup['kind'],status:ComparisonGroup['status']):ComparisonGroup=>({kind,status,videoCount:null,sample:null});

/** Same credit-time cohort and pair weighting as the video report.
 * Current category/duration and eligibility, not historical snapshots.
 * Limit candidates before querying the ledger; never silently truncate rows. */
export function readComparison(db:DatabaseSync,videoId:string,ownerId:string,period:ReportPeriod,maxRows:number,config:DiscoveryConfig,targetPairs=MIN_QUALITY_PAIRS):ComparisonReport|null{
  const target=db.prepare('SELECT category,duration_seconds,status,visibility,moderation_state FROM videos WHERE id=? AND creator_id=?').get(videoId,ownerId);
  if(!target)return null;
  const duration=Number(target.duration_seconds);
  if(!Number.isFinite(duration)||duration<=0)return null;
  const category=String(target.category);
  const targetPublic=target.status==='published'&&target.visibility==='public'&&target.moderation_state==='active';
  const minDuration=duration/2,maxDuration=duration*2;
  const common="v.id<>? AND v.category=? AND v.duration_seconds>=? AND v.duration_seconds<=? AND v.status='published' AND v.moderation_state='active'";
  function group(kind:ComparisonGroup['kind']):ComparisonGroup{
    if(kind==='peers'&&targetPairs<MIN_QUALITY_PAIRS)return unavailable(kind,'insufficient');
    if(kind==='peers'&&(!targetPublic||!db.prepare('SELECT 1 FROM videos v WHERE v.id=? AND ('+discoveryVideoPredicate(config)+')').get(videoId)))return unavailable(kind,'ineligible');
    const filter=kind==='own'?'v.creator_id=?':"v.creator_id<>? AND v.visibility='public' AND ("+discoveryVideoPredicate(config)+")";
    const candidates=db.prepare('SELECT v.id FROM videos v WHERE '+common+' AND '+filter+' ORDER BY v.published_at DESC,v.id DESC LIMIT ?').all(videoId,category,minDuration,maxDuration,ownerId,MAX_COMPARISON_VIDEOS) as {id:string}[];
    const minimum=kind==='own'?MIN_OWN_VIDEOS:MIN_PEER_VIDEOS;
    if(candidates.length<minimum)return unavailable(kind,'insufficient');
    const ids=candidates.map(v=>v.id);
    const where=' FROM video_views vv JOIN videos v ON v.id=vv.video_id WHERE vv.video_id IN ('+ids.map(()=>'?').join(',')+") AND vv.counted=1 AND vv.counted_at>=? AND vv.counted_at<? AND vv.viewer_key<>'' AND vv.watch_seconds>=0";
    const args=[...ids,period.from,period.to];
    const count=Number(db.prepare('SELECT COUNT(*) c FROM (SELECT 1'+where+' LIMIT ?)').get(...args,maxRows+1)?.c??0);
    if(count>maxRows)return unavailable(kind,'budget');
    const row=db.prepare(`WITH pairs AS (
      SELECT vv.video_id,v.creator_id,vv.viewer_key,COUNT(*) sessions,AVG(vv.watch_seconds) seconds,
      AVG(MIN(100.0,100.0*vv.watch_seconds/v.duration_seconds)) percentage
      ${where} GROUP BY vv.video_id,vv.viewer_key
    ), eligible AS (
      SELECT video_id FROM pairs GROUP BY video_id HAVING COUNT(*)>=?
    )
    SELECT COUNT(DISTINCT p.video_id) videoCount,COUNT(DISTINCT p.creator_id) creatorCount,
      COUNT(*) viewerVideoPairs,COALESCE(SUM(p.sessions),0) creditedSessions,AVG(p.seconds) averageWatchSeconds,AVG(p.percentage) averagePercentageViewed
      FROM pairs p JOIN eligible e ON p.video_id=e.video_id`).get(...args,MIN_QUALITY_PAIRS) as {videoCount:number;creatorCount:number}&QualitySample;
    if(row.videoCount<minimum||(kind==='peers'&&row.creatorCount<MIN_PEER_CREATORS))return unavailable(kind,'insufficient');
    const {videoCount,creatorCount:_,...sample}=row;
    return {kind,status:'ready',videoCount,sample};
  }
  return {category,minDuration,maxDuration,groups:[group('own'),group('peers')]};
}
