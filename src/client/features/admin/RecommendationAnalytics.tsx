import {useEffect,useState,useRef,type FormEvent} from 'react';
import {api} from '../../api.ts';

type Settings={mode:'legacy'|'shadow'|'experimental';weight:number;experimentPercent:number};
type Status={region:string;discoveryFilterActive:boolean;version:string;settings:Settings;globalEnabled:boolean;
  snapshot:{status:string;generatedAt:string|null;candidates:number;features:number;ttlSeconds:number;retryAfter:number};
  diagnostics:{evaluated:number;changedTop10:number;experimentalServed:number}};
const endpoint='/api/admin/analytics/recommendations';
const labels:Record<string,string>={missing:'Не подготовлен',ready:'Готов',stale:'Устарел',budget:'Превышен бюджет',error:'Ошибка'};
export function RecommendationAnalytics(){
  const [data,setData]=useState<Status|null>(null),[draft,setDraft]=useState<Settings|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const pending=useRef(false),controller=useRef<AbortController|null>(null);
  const accept=(result:Status)=>{setData(result);setDraft(result.settings);};
  async function request(method:'GET'|'PATCH'|'POST',body?:Settings){
    if(pending.current)return;
    pending.current=true;setBusy(true);setError('');setNotice('');
    const current=new AbortController();controller.current=current;
    const timer=window.setTimeout(()=>current.abort(),20_000);
    try{
      const result=await api<Status>(endpoint+(method==='POST'?'/refresh':''),{
        method,signal:current.signal,...(body?{body:JSON.stringify(body)}:{})
      });
      if(controller.current!==current)return;
      accept(result);
      if(method==='PATCH')setNotice('Настройки сохранены.');
      if(method==='POST')setNotice('Обновление снимка завершено.');
    }catch(err){if(controller.current===current)setError(err instanceof Error?err.message:String(err));}
    finally{window.clearTimeout(timer);if(controller.current===current){controller.current=null;pending.current=false;setBusy(false);}}
  }
  useEffect(()=>{void request('GET');return ()=>{controller.current?.abort();controller.current=null;pending.current=false;};},[]);
  function save(event:FormEvent){
    event.preventDefault();if(!draft)return;
    if(draft.mode==='experimental'&&draft.experimentPercent>0&&!window.confirm('Включить эксперимент для ограниченной группы авторизованных зрителей?'))return;
    void request('PATCH',draft);
  }
  return <section className="panel">
    <h2>Аналитика рекомендаций</h2>
    <p>Пилот оценки качества просмотра. Использует сохранённый профиль региона аккаунта из раздела выше. Режим и охват пилота действуют на текущем экземпляре.</p>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    <button disabled={busy} onClick={()=>void request('GET')}>Обновить статус</button>
    {data&&draft&&<>
      <p>Регион: <strong>{data.region}</strong> · {data.version} · фильтр выдачи: {data.discoveryFilterActive?'включён':'выключен'}</p>
      <p>Общий выключатель профилей при последнем обновлении: <strong>{data.globalEnabled?'разрешено':'выключено'}</strong>. После изменения профиля выше обновите статус. GLOBAL off и региональный off всегда блокируют пилот.</p>
      <form onSubmit={save}>
        <label>Режим <select value={draft.mode} disabled={busy} onChange={e=>setDraft({...draft,mode:e.target.value as Settings['mode']})}>
          <option value="legacy">Legacy — прежняя выдача</option><option value="shadow">Shadow — сравнение без изменения выдачи</option>
          <option value="experimental">Experimental — ограниченная группа</option>
        </select></label>
        <p>При отключённом профиле или отсутствии свежих данных автоматически используется Legacy. Гости всегда получают прежнюю выдачу.</p>
        <label>Дополнительный масштаб сигнала (поверх регионального предела): {draft.weight.toFixed(2)} <input type="range" min="0" max="1" step="0.05" value={draft.weight} disabled={busy} onChange={e=>setDraft({...draft,weight:Number(e.target.value)})}/></label>
        <label>Охват эксперимента: {draft.experimentPercent}% <input type="range" min="0" max="10" step="1" value={draft.experimentPercent} disabled={busy||draft.mode!=='experimental'} onChange={e=>setDraft({...draft,experimentPercent:Number(e.target.value)})}/></label>
        <div className="table-actions"><button className="primary" disabled={busy}>Сохранить</button>
          <button type="button" disabled={busy} onClick={()=>void request('PATCH',{mode:'legacy',weight:0,experimentPercent:0})}>Вернуть Legacy</button></div>
      </form>
      <h3>Снимок признаков</h3>
      <p>{labels[data.snapshot.status]??data.snapshot.status} · подготовлено {data.snapshot.features} из {data.snapshot.candidates} видео.</p>
      <p>Обновлён: {data.snapshot.generatedAt?new Date(data.snapshot.generatedAt).toLocaleString('ru'):'—'} · срок действия {data.snapshot.ttlSeconds/60} мин.</p>
      <button disabled={busy} onClick={()=>void request('POST')}>Подготовить снимок</button>
      <p>Только вручную, не чаще раза в минуту. Расчёт может кратковременно блокировать SQLite; не обновляйте во время пиковой нагрузки.</p>
      <h3>Диагностика (с последнего снимка)</h3>
      <p>Сравнено выдач: {data.diagnostics.evaluated} · изменился топ-10: {data.diagnostics.changedTop10} · экспериментальных выдач: {data.diagnostics.experimentalServed}.</p>
      <p>Изменение порядка не доказывает улучшение рекомендаций. CTR и удержание пока не используются как веса.</p>
    </>}
  </section>;
}
