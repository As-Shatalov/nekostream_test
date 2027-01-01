import type {DatabaseSync} from 'node:sqlite';
import type {createReportingService} from '../analytics/service.ts';
import {previewWatchQualityAdjustment,RECOMMENDATION_ALGORITHM_VERSION} from './recommendations.ts';
import type {createExperimentStore} from './experiment-store.ts';
import type {RegionCode} from '../../region-policy.ts';
import {discoveryVideoPredicate,type DiscoveryConfig} from '../../region-router.ts';
import type {ReportDays} from '../analytics/period.ts';
export function createExperimentService(db:DatabaseSync,store:ReturnType<typeof createExperimentStore>,reporting:ReturnType<typeof createReportingService>,config:DiscoveryConfig){
  return {
    preview(region:RegionCode,videoId:string,days:ReportDays){
      const policy=store.effective(region);
      const base={policy,liveAlgorithm:RECOMMENDATION_ALGORITHM_VERSION,liveRankingChanged:false as const,instanceRegion:config.region,discoveryFilterActive:config.enabled};
      if(policy.mode==='off')return {...base,status:'disabled' as const,adjustment:null};
      // Never use a requested account policy region to bypass instance access.
      const video=db.prepare("SELECT v.creator_id FROM videos v WHERE v.id=? AND v.visibility='public' AND v.status='published' AND v.moderation_state='active' AND ("+discoveryVideoPredicate(config)+")").get(videoId);
      if(!video)return {...base,status:'ineligible' as const,adjustment:null};
      const report=reporting.report({ownerId:String(video.creator_id),videoId},days);
      const sample=report?.quality.overall;
      const reference=report?.comparison?.groups.find(g=>g.kind==='peers'&&g.status==='ready')?.sample;
      if(!sample||!reference||!report?.recommendationSignal?.sufficient||reference.viewerVideoPairs<100)return {...base,status:'insufficient' as const,adjustment:null};
      return {...base,status:'ready' as const,adjustment:previewWatchQualityAdjustment(sample,reference,policy),
        sample:{pairs:sample.viewerVideoPairs,percentage:sample.averagePercentageViewed,seconds:sample.averageWatchSeconds},
        reference:{pairs:reference.viewerVideoPairs,percentage:reference.averagePercentageViewed,seconds:reference.averageWatchSeconds}};
    }
  };
}
