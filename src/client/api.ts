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

export const fmt=(n:number|string=0)=>Intl.NumberFormat('ru',{notation:'compact',maximumFractionDigits:1}).format(Number(n));
export const date=(v:string)=>new Intl.DateTimeFormat('ru',{day:'numeric',month:'short',year:'numeric'}).format(new Date(v));
