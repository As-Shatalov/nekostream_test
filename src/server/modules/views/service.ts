import {mergeCoverage} from './retention.ts';
import { thresholdForVideo, VIEW_DEDUPE_MINUTES } from './metrics.ts';
import { normalizeProgress } from './progress.ts';
import type { ViewReport,ViewRepository,ViewResult } from './types.ts';

export function createViewService({views,uid,clock=Date.now}:{views:ViewRepository;uid:()=>string;clock?:()=>number}) {
  return {
    record(report:ViewReport):ViewResult|null {
      return views.transaction(tx=>{
        const video=tx.findPlayable(report.videoId,report.viewer);
        if(!video)return null;
        const at=clock();
        const previous=tx.findSession(video.id,report.progress.sessionId,report.viewerKey);
        const update=normalizeProgress(report.progress,Number(video.duration_seconds||0),previous,at);
        const id=previous?.id??uid();
        if(previous)tx.updateSession(id,update);
        else tx.insertSession(id,report,update);
        if(report.progress.coverage){
          const stored=tx.readCoverage(id);
          const coverage=mergeCoverage(report.progress.coverage,stored,Number(video.duration_seconds||0),update.watchSeconds);
          if(coverage&&(!stored||coverage.bins.some((n,i)=>n!==stored.bins[i])))tx.saveCoverage(id,coverage);
        }
        const threshold=thresholdForVideo(Number(video.duration_seconds||0));
        let countedView=false;
        if(!previous?.counted&&update.watchSeconds>=threshold){
          const cutoff=new Date(at-VIEW_DEDUPE_MINUTES*60_000).toISOString();
          if(!tx.hasRecentCredit(video.id,report.viewerKey,cutoff,id)){
            tx.credit(video.id,id,update.stamp);
            countedView=true;
            if(report.progress.impressionId)tx.attributeCredit?.(report.progress.impressionId,video.id,report.viewerKey,id,update.stamp);
          }
        }
        if(report.viewer)tx.saveHistory(report.viewer.id,video.id,Math.floor(update.currentTime),update.stamp);
        return {ok:true,countedView,publicViews:tx.publicViews(video.id),watchSeconds:update.watchSeconds,viewThresholdSeconds:threshold,dedupeMinutes:VIEW_DEDUPE_MINUTES};
      });
    }
  };
}
