/** Experimental recommendation feature contract, not an active ranking rule.
 * A viewer-video pair is a pseudonymous observation, not a verified person. */
export const MIN_QUALITY_PAIRS=20;
export type QualitySample={viewerVideoPairs:number;creditedSessions:number;averageWatchSeconds:number|null;averagePercentageViewed:number|null};
export type DurationBand='under_60s'|'1_to_5min'|'5_to_20min'|'20min_plus';
export type QualityBand=QualitySample&{band:DurationBand};
export type QualityReport={overall:QualitySample;durationBands:QualityBand[]};
export function recommendationWatchSignal(sample:QualitySample){
  const sufficient=sample.viewerVideoPairs>=MIN_QUALITY_PAIRS&&sample.averageWatchSeconds!==null&&sample.averagePercentageViewed!==null;
  return {version:'watch-quality-v1' as const,mode:'offline-preview' as const,minimumPairs:MIN_QUALITY_PAIRS,sufficient,
    averageWatchSeconds:sufficient?sample.averageWatchSeconds:null,
    averagePercentageViewed:sufficient?sample.averagePercentageViewed:null};
}
