import type {ChunkSession} from '../../upload-chunks.ts';
export type UploadMetadata={title:string;description:string;category:string;visibility:'public'|'unlisted'|'private';tags:string[]};
export type UploadCreate=UploadMetadata&{fileName:string;fileSize:number;mimeType:string};
export type UploadSession=ChunkSession&{user_id:string;file_name:string;mime_type:string;thumbnail_temp_name:string;title:string;description:string;category:string;visibility:string;tags:string;video_id:string|null;error:string|null;created_at:string;updated_at:string};
export class UploadSessionError extends Error {
  constructor(public readonly status:400|404|409|429,message:string){super(message);}
}
export interface UploadSessionRepository {
  find(id:string,userId:string):UploadSession|null;
  activeCount(userId:string):number;
  insert(row:UploadSession):void;
  progress(id:string,userId:string,bytes:number,stamp:string,uploadingOnly?:boolean):void;
  metadata(id:string,data:UploadMetadata,stamp:string):void;
  thumbnail(id:string,name:string,stamp:string):void;
  cancel(id:string,stamp:string):void;
  stale(cutoff:string):string[];
  findStale(id:string,cutoff:string):UploadSession|null;
  remove(id:string):void;
}
