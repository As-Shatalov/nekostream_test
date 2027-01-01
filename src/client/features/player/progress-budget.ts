/** At most one outstanding analytics request per mounted player.
 * No pending promises or queued payloads. A trailing flush is just a boolean. */
export function createProgressBudget(timeoutMs=10_000){
  let active:{controller:AbortController;timer:ReturnType<typeof setTimeout>}|null=null;
  let trailing=false;
  return {
    busy(){return active!==null;},
    defer(){trailing=true;},
    start(){
      if(active)return null;
      const controller=new AbortController();
      const timer=setTimeout(()=>controller.abort(),timeoutMs);
      active={controller,timer};
      return {
        signal:controller.signal,
        finish(){
          clearTimeout(timer);
          if(active?.controller!==controller)return false;
          active=null;const flush=trailing;trailing=false;return flush;
        }
      };
    },
    cancel(){if(active){clearTimeout(active.timer);active.controller.abort();}active=null;trailing=false;}
  };
}
