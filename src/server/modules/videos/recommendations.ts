import {MIN_QUALITY_PAIRS,type QualitySample} from '../analytics/quality.ts';
import { scoreRecommendation } from '../../region-policy.ts';
import type { Video, Personalization } from './types.ts';

export const RECOMMENDATION_ALGORITHM_VERSION='legacy-v1' as const;

/** Stable ordering of the same candidate set. Preserve the existing score
 * precision, reason priority and tie order. One timestamp per ranking run
 * makes results reproducible; do not mix access policy into scoring. */
export function rankRecommendations(videos:readonly Video[],context:Personalization,at:number) {
  const {affinities,followedCreators,weights}=context;
  return videos.map(video=>{
    const score=scoreRecommendation(video,affinities,followedCreators,weights,at);
    const why=followedCreators.has(video.creator_id)
      ? 'Автор из ваших подписок'
      : affinities.has(video.category)
        ? `Вы часто смотрите ${video.category}`
        : Number(video.views)>5000 ? 'Популярно сейчас' : 'Свежее видео';
    return {...video,recommendation_score:Number(score.toFixed(3)),why_recommended:why};
  }).sort((a,b)=>b.recommendation_score-a.recommendation_score);
}

/** Offline experiment only: the caller must provide a reference from matching
 * duration/category and eligible discovery context, excluding this video.
 * Comparison cohorts are preliminary, not validated ranking baselines. Never call in live feed. */
export function previewWatchQualityAdjustment(sample:QualitySample,reference:QualitySample,settings:{absoluteWeight:number;maxAdjustment:number}={absoluteWeight:.5,maxAdjustment:.25}):number{
  const valid=(x:QualitySample,min:number)=>Number.isInteger(x.viewerVideoPairs)&&x.viewerVideoPairs>=min
    && x.averageWatchSeconds!==null&&Number.isFinite(x.averageWatchSeconds)&&x.averageWatchSeconds>=0
    && x.averagePercentageViewed!==null&&Number.isFinite(x.averagePercentageViewed)&&x.averagePercentageViewed>=0&&x.averagePercentageViewed<=100;
  if(!valid(sample,MIN_QUALITY_PAIRS)||!valid(reference,100))return 0;
  if(!Number.isFinite(settings.absoluteWeight)||settings.absoluteWeight<0||settings.absoluteWeight>1||!Number.isFinite(settings.maxAdjustment)||settings.maxAdjustment<0||settings.maxAdjustment>.25)return 0;
  const seconds=sample.averageWatchSeconds!,baseline=reference.averageWatchSeconds!;
  const absolute=(seconds-baseline)/Math.max(1,seconds+baseline);
  const relative=(sample.averagePercentageViewed!-reference.averagePercentageViewed!)/100;
  const confidence=sample.viewerVideoPairs/(sample.viewerVideoPairs+50);
  return settings.maxAdjustment*confidence*(absolute*settings.absoluteWeight+relative*(1-settings.absoluteWeight)) || 0;
}
