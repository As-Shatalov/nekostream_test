import {TRAFFIC_BATCH_SIZE,TRAFFIC_QUEUE_SIZE,type TrafficEvent} from '../../../shared/traffic.ts';
import {api} from '../../api.ts';

// One bounded queue and one in-flight request per tab, no retry backlog.
export function createTrafficQueue(send:(events:TrafficEvent[],signal:AbortSignal)=>Promise<unknown>,delay=750){
  const pending:TrafficEvent[]=[];
  let timer:ReturnType<typeof setTimeout>|null=null,busy=false;
  const schedule=()=>{
    if(timer||busy||!pending.length)return;
    timer=setTimeout(()=>{timer=null;void flush();},delay);
  };
  async function flush(){
    if(busy||!pending.length)return;
    busy=true;
    const batch=pending.splice(0,TRAFFIC_BATCH_SIZE);
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),10000);
    try{await send(batch,controller.signal);}catch{/* Best effort, never retry indefinitely. */}
    finally{clearTimeout(timeout);busy=false;schedule();}
  }
  return {
    add(event:TrafficEvent){
      if(pending.length>=TRAFFIC_QUEUE_SIZE)return false;
      pending.push(event);schedule();return true;
    }
  };
}
const queue=createTrafficQueue((events,signal)=>api('/api/analytics/traffic',{method:'POST',signal,body:JSON.stringify({events})}));
export const recordTraffic=queue.add;

type Observation={visible:boolean;timer:ReturnType<typeof setTimeout>|null;onQualified:()=>void};
const observed=new Map<Element,Observation>();
let observer:IntersectionObserver|null=null;
function reset(entry:Observation){if(entry.timer!==null)clearTimeout(entry.timer);entry.timer=null;}
function arm(element:Element,entry:Observation){
  if(entry.timer!==null||!entry.visible||document.visibilityState!=='visible')return;
  entry.timer=setTimeout(()=>{
    entry.timer=null;
    if(observed.get(element)!==entry||!entry.visible||document.visibilityState!=='visible')return;
    remove(element);entry.onQualified();
  },1000);
}
function visibility(){
  for(const [element,entry] of observed){reset(entry);if(document.visibilityState==='visible')arm(element,entry);}
}
function remove(element:Element){
  const entry=observed.get(element);if(entry)reset(entry);
  observed.delete(element);observer?.unobserve(element);
  if(!observed.size){observer?.disconnect();observer=null;document.removeEventListener('visibilitychange',visibility);}
}
/** One observer for mounted, not-yet-qualified thumbnails. Cleanup is mandatory. */
export function observeThumbnail(element:Element,onQualified:()=>void){
  if(typeof IntersectionObserver==='undefined')return ()=>{};
  if(!observer){
    observer=new IntersectionObserver(entries=>{
      for(const item of entries){
        const entry=observed.get(item.target);if(!entry)continue;
        entry.visible=item.isIntersecting&&item.intersectionRatio>=.5;
        if(entry.visible)arm(item.target,entry);else reset(entry);
      }
    },{threshold:[0,.5]});
    document.addEventListener('visibilitychange',visibility);
  }
  observed.set(element,{visible:false,timer:null,onQualified});observer.observe(element);
  return ()=>remove(element);
}
