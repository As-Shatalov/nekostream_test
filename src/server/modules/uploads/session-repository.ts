import type {DatabaseSync} from 'node:sqlite';
import {inTransaction} from '../../database/transaction.ts';
import {UploadSessionError,type UploadSessionRepository,type UploadSession} from './session-types.ts';

export function createUploadSessionRepository(db:DatabaseSync):UploadSessionRepository {
  const count=(userId:string)=>Number(db.prepare("SELECT COUNT(*) c FROM upload_sessions WHERE user_id=? AND status IN ('uploading','assembling')").get(userId)?.c??0);
  return {
    find:(id,userId)=>(db.prepare('SELECT * FROM upload_sessions WHERE id=? AND user_id=?').get(id,userId) as UploadSession|undefined)??null,
    activeCount:count,
    insert(row){inTransaction(db,'write',()=>{
      if(count(row.user_id)>=3)throw new UploadSessionError(429,'У вас уже 3 незавершённые загрузки. Завершите или отмените одну из них.');
      db.prepare(`INSERT INTO upload_sessions(id,user_id,file_name,file_size,mime_type,temp_name,thumbnail_temp_name,received_bytes,title,description,category,visibility,tags,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,0,?,?,?,?,?,'uploading',?,?)`).run(row.id,row.user_id,row.file_name,row.file_size,row.mime_type,row.temp_name,'',row.title,row.description,row.category,row.visibility,row.tags,row.created_at,row.updated_at);
    });},
    progress(id,user,bytes,stamp,uploadingOnly=false){
      db.prepare('UPDATE upload_sessions SET received_bytes=?,updated_at=? WHERE id=? AND user_id=?'+(uploadingOnly?" AND status='uploading'":'')).run(bytes,stamp,id,user);
    },
    metadata(id,data,stamp){db.prepare('UPDATE upload_sessions SET title=?,description=?,category=?,visibility=?,tags=?,updated_at=? WHERE id=?').run(data.title,data.description,data.category,data.visibility,JSON.stringify(data.tags),stamp,id);},
    thumbnail(id,name,stamp){db.prepare('UPDATE upload_sessions SET thumbnail_temp_name=?,updated_at=? WHERE id=?').run(name,stamp,id);},
    cancel(id,stamp){db.prepare("UPDATE upload_sessions SET status='cancelled',updated_at=? WHERE id=?").run(stamp,id);},
    stale:cutoff=>(db.prepare('SELECT id FROM upload_sessions WHERE updated_at<?').all(cutoff) as {id:string}[]).map(row=>row.id),
    findStale:(id,cutoff)=>(db.prepare('SELECT * FROM upload_sessions WHERE id=? AND updated_at<?').get(id,cutoff) as UploadSession|undefined)??null,
    remove(id){db.prepare('DELETE FROM upload_sessions WHERE id=?').run(id);}
  };
}
