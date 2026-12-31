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
