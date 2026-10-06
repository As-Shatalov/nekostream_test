export async function api<T=any>(path:string,options:RequestInit={}){
  const isForm=options.body instanceof FormData;
  const res=await fetch(path,{credentials:'include',...options,headers:{...(isForm?{}:{'Content-Type':'application/json'}),...(options.headers||{})}});
  const data=await res.json().catch(()=>({}));
  if(!res.ok) throw new Error(data.error||`HTTP ${res.status}`);
  return data as T;
}

export function uploadForm<T=any>(path:string,body:FormData,onProgress?:(loaded:number,total:number,percent:number)=>void){
  return new Promise<T>((resolve,reject)=>{
    const xhr=new XMLHttpRequest();
    xhr.open('POST',path);
    xhr.withCredentials=true;
    xhr.responseType='json';

    xhr.upload.addEventListener('progress',event=>{
      if(!event.lengthComputable)return;
      const percent=Math.min(100,Math.round((event.loaded/event.total)*100));
      onProgress?.(event.loaded,event.total,percent);
    });

    xhr.addEventListener('load',()=>{
      const data=xhr.response||{};
      if(xhr.status>=200&&xhr.status<300){
        resolve(data as T);
        return;
      }
      reject(new Error(data?.error||`HTTP ${xhr.status}`));
    });

    xhr.addEventListener('error',()=>reject(new Error('Соединение оборвалось во время загрузки')));
    xhr.addEventListener('timeout',()=>reject(new Error('Загрузка превысила допустимое время ожидания')));
    xhr.send(body);
  });
}

export type ChunkUploadSession = {
  id: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  receivedBytes: number;
  status: 'uploading' | 'assembling' | 'completed' | 'cancelled' | 'failed';
  videoId?: string | null;
  error?: string | null;
};

function wait(ms:number){
  return new Promise(resolve=>window.setTimeout(resolve,ms));
}

function sendBinaryChunk(
  uploadId:string,
  chunk:Blob,
  offset:number,
  onProgress?:(loadedInChunk:number)=>void
){
  return new Promise<{receivedBytes:number;fileSize:number;complete:boolean}>((resolve,reject)=>{
    const xhr=new XMLHttpRequest();
    xhr.open('PUT',`/api/studio/upload-sessions/${uploadId}/chunk`);
    xhr.withCredentials=true;
    xhr.responseType='json';
    xhr.setRequestHeader('Content-Type','application/octet-stream');
    xhr.setRequestHeader('X-Upload-Offset',String(offset));

    xhr.upload.addEventListener('progress',event=>{
      if(event.lengthComputable) onProgress?.(event.loaded);
    });

    xhr.addEventListener('load',()=>{
      const data=xhr.response||{};
      if(xhr.status>=200&&xhr.status<300){
        resolve(data);
        return;
      }
      const error:any=new Error(data?.error||`HTTP ${xhr.status}`);
      error.status=xhr.status;
      error.expectedOffset=data?.expectedOffset;
      reject(error);
    });
    xhr.addEventListener('error',()=>reject(new Error('Соединение оборвалось во время передачи чанка')));
    xhr.addEventListener('abort',()=>reject(new Error('Передача чанка была прервана')));
    xhr.send(chunk);
  });
}

export async function uploadVideoChunks(
  uploadId:string,
  file:File,
  onProgress?:(loaded:number,total:number,percent:number)=>void,
  onRetry?:(attempt:number,message:string)=>void
){
  const chunkSize=8*1024*1024;
  let session=await api<ChunkUploadSession>(`/api/studio/upload-sessions/${uploadId}`);
  if(session.status==='completed') return session;

  let offset=Math.max(0,Math.min(file.size,Number(session.receivedBytes||0)));
  onProgress?.(offset,file.size,Math.min(100,Math.round((offset/file.size)*100)));

  while(offset<file.size){
    const end=Math.min(file.size,offset+chunkSize);
    const chunk=file.slice(offset,end);
    let sent=false;
    let lastError:unknown=null;

    for(let attempt=0;attempt<8&&!sent;attempt++){
      try{
        const result=await sendBinaryChunk(uploadId,chunk,offset,loadedInChunk=>{
          const loaded=Math.min(file.size,offset+loadedInChunk);
          onProgress?.(loaded,file.size,Math.min(100,Math.round((loaded/file.size)*100)));
        });
        offset=Math.max(offset,Number(result.receivedBytes||end));
        onProgress?.(offset,file.size,Math.min(100,Math.round((offset/file.size)*100)));
        sent=true;
      }catch(error:any){
        lastError=error;
        const delay=Math.min(15000,1000*(2**attempt));
        onRetry?.(attempt+1,error?.message||'Связь оборвалась');

        try{
          await wait(Math.min(delay,3000));
          session=await api<ChunkUploadSession>(`/api/studio/upload-sessions/${uploadId}`);
          if(session.status==='completed') return session;
          const serverOffset=Math.max(0,Math.min(file.size,Number(session.receivedBytes||0)));
          if(serverOffset!==offset){
            offset=serverOffset;
            onProgress?.(offset,file.size,Math.min(100,Math.round((offset/file.size)*100)));
            sent=true;
            break;
          }
        }catch{
          await wait(delay);
        }
      }
    }

    if(!sent){
      throw lastError instanceof Error
        ? lastError
        : new Error('Не удалось продолжить загрузку после нескольких попыток');
    }
  }

  return await api<ChunkUploadSession>(`/api/studio/upload-sessions/${uploadId}`);
}

export const fmt=(n:number|string=0)=>Intl.NumberFormat('ru',{notation:'compact',maximumFractionDigits:1}).format(Number(n));
export const date=(v:string)=>new Intl.DateTimeFormat('ru',{day:'numeric',month:'short',year:'numeric'}).format(new Date(v));
