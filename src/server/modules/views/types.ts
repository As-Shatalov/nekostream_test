import type {CoverageSnapshot} from '../../../shared/retention.ts';
export type ViewViewer={id:string;role?:string}|null|undefined;
export type ViewProgress={sessionId:string;watchSeconds:number;currentTime?:number;completion:number;coverage?:CoverageSnapshot;impressionId?:string};
export type ViewReport={videoId:string;viewer:ViewViewer;viewerKey:string;progress:ViewProgress};
export type ViewVideo={id:string;creator_id:string;duration_seconds:number;views:number;status:string;visibility:string};
export type ViewSession={id:string;watch_seconds:number;counted:number;created_at:string;last_seen_at:string;current_position:number;completion:number};
export type ViewResult={ok:true;countedView:boolean;publicViews:number;watchSeconds:number;viewThresholdSeconds:number;dedupeMinutes:number};
export type ViewUpdate={watchSeconds:number;currentTime:number;completion:number;stamp:string};
export interface ViewTransaction {
  findPlayable(videoId:string,viewer:ViewViewer):ViewVideo|null;
  findSession(videoId:string,sessionId:string,viewerKey:string):ViewSession|null;
  insertSession(id:string,report:ViewReport,update:ViewUpdate):void;
  updateSession(id:string,update:ViewUpdate):void;
  readCoverage(id:string):CoverageSnapshot|null;
  saveCoverage(id:string,coverage:CoverageSnapshot):void;
  hasRecentCredit(videoId:string,viewerKey:string,cutoff:string,sessionId:string):boolean;
  credit(videoId:string,id:string,stamp:string):void;
  attributeCredit?(impressionId:string,videoId:string,viewerKey:string,viewId:string,stamp:string):void;
  saveHistory(userId:string,videoId:string,position:number,stamp:string):void;
  publicViews(videoId:string):number;
}
/** Transaction callback must be synchronous and atomic. A future database
 * adapter must provide equivalent isolation; this is the SQLite-era contract. */
export interface ViewRepository {
  transaction<T>(work:(tx:ViewTransaction)=>T):T;
}
