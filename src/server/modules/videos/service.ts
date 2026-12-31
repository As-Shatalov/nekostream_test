import { effectiveAccountRegion } from '../../region-policy.ts';
import { rankRecommendations } from './recommendations.ts';
import type { FeedRequest, VideoRepository, VideoViewer } from './types.ts';

export function createVideoService({videos,clock=Date.now}:{videos:VideoRepository;clock?:()=>number}) {
  return {
    async feed(request:FeedRequest,viewer:VideoViewer) {
      const rows=await videos.feed(request);
      if(request.sort==='latest')return {videos:rows};
      // Legacy top sort is within the latest 80, not a catalog-wide ranking.
      if(request.sort==='top')return {videos:[...rows].sort((a,b)=>Number(b.views)-Number(a.views))};
      const context=await videos.personalization(viewer?.id,effectiveAccountRegion(viewer));
      return {videos:rankRecommendations(rows,context,clock())};
    },
    async top(window:string) {
      const since=window==='24h' ? new Date(clock()-86_400_000).toISOString()
        : window==='7d' ? new Date(clock()-7*86_400_000).toISOString()
        : '1970-01-01T00:00:00.000Z';
      return {videos:await videos.top(since)};
    },
    search(query:string){return videos.search(query);},
    detail(id:string,viewer:VideoViewer){return videos.detail(id,viewer);}
  };
}
