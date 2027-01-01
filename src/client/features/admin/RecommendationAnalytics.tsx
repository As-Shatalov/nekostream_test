import {useEffect,useState,useRef,type FormEvent} from 'react';
import {api} from '../../api.ts';
import {RecommendationAB} from './RecommendationAB.tsx';

type Settings={mode:'legacy'|'shadow'|'experimental';weight:number;experimentPercent:number;autoRefresh:boolean;enhancedSignals:boolean};
type Status={region:string;discoveryFilterActive:boolean;version:string;settings:Settings;globalEnabled:boolean;
  snapshot:{status:string;generatedAt:string|null;candidates:number;features:number;extras:{trafficVideos:number;coverageVideos:number;trafficBudget:boolean;coverageBudget:boolean}|null;ttlSeconds:number;retryAfter:number};
  automatic:{running:boolean;state:string;checkSeconds:number;refreshSeconds:number;retryNotBefore:string|null;lastDurationMs:number|null;lastSource:'manual'|'automatic'|null};
  diagnostics:{evaluated:number;changedTop10:number;experimentalServed:number}};
const endpoint='/api/admin/analytics/recommendations';
const autoLabels:Record<string,string>={idle:'Ожидание первой проверки',disabled:'Отключено',waiting:'Ожидание интервала',processing:'Пауза: обработка видео',refreshed:'Снимок обновлён',backoff:'Увеличенный интервал',error:'Ошибка, повтор отложен'};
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
        <label>Режим <select value={draft.mode} disabled={busy} onChange={e=>setDraft({...draft,mode:e.target.value as Settings['mode'],autoRefresh:e.target.value==='legacy'?false:draft.autoRefresh,enhancedSignals:e.target.value==='legacy'?false:draft.enhancedSignals})}>
          <option value="legacy">Legacy — прежняя выдача</option><option value="shadow">Shadow — сравнение без изменения выдачи</option>
          <option value="experimental">Experimental — ограниченная группа</option>
        </select></label>
        <p>При отключённом профиле или отсутствии свежих данных автоматически используется Legacy. Гости всегда получают прежнюю выдачу.</p>
        <label>Дополнительный масштаб сигнала (поверх регионального предела): {draft.weight.toFixed(2)} <input type="range" min="0" max="1" step="0.05" value={draft.weight} disabled={busy} onChange={e=>setDraft({...draft,weight:Number(e.target.value)})}/></label>
        <label>Охват эксперимента: {draft.experimentPercent}% <input type="range" min="0" max="10" step="1" value={draft.experimentPercent} disabled={busy||draft.mode!=='experimental'} onChange={e=>setDraft({...draft,experimentPercent:Number(e.target.value)})}/></label>
        <label><input type="checkbox" checked={draft.autoRefresh} disabled={busy||draft.mode==='legacy'} onChange={e=>setDraft({...draft,autoRefresh:e.target.checked})}/> Автоматически обновлять снимок</label>
        <label><input type="checkbox" checked={draft.enhancedSignals} disabled={busy||draft.mode==='legacy'} onChange={e=>setDraft({...draft,enhancedSignals:e.target.checked})}/> Дополнительные сигналы (watch-quality-v2)</label>
        <p>CTR с поправкой на выборку, измеренное покрытие, небольшая поддержка свежих видео и разнообразие авторов. После включения подготовьте новый снимок. Начинайте с Shadow.</p>
        <p>Автообновление по умолчанию выключено. При разрешённом эксперименте обновляет снимок не чаще раза в 10 минут; при очереди обработки видео откладывается.</p>
        <div className="table-actions"><button className="primary" disabled={busy}>Сохранить</button>
          <button type="button" disabled={busy} onClick={()=>void request('PATCH',{mode:'legacy',weight:0,experimentPercent:0,autoRefresh:false,enhancedSignals:false})}>Вернуть Legacy</button></div>
      </form>
      <h3>Снимок признаков</h3>
      <p>{labels[data.snapshot.status]??data.snapshot.status} · подготовлено {data.snapshot.features} из {data.snapshot.candidates} видео.</p>
      {data.snapshot.extras&&<p>Дополнительные признаки: CTR — {data.snapshot.extras.trafficVideos} видео{data.snapshot.extras.trafficBudget?' (бюджет превышен)':''}; покрытие — {data.snapshot.extras.coverageVideos} видео{data.snapshot.extras.coverageBudget?' (бюджет превышен)':''}.</p>}
      <p>Обновлён: {data.snapshot.generatedAt?new Date(data.snapshot.generatedAt).toLocaleString('ru'):'—'} · срок действия {data.snapshot.ttlSeconds/60} мин.</p>
      <button disabled={busy} onClick={()=>void request('POST')}>Подготовить снимок</button>
      <p>Ручное обновление — не чаще раза в минуту. Автоматический режим пропускает очередь FFmpeg, а ручной — нет. SQLite синхронная: не запускайте расчёт вручную в пик нагрузки.</p>
      <p>Планировщик: {data.automatic.running?'запущен':'не запущен'} · {autoLabels[data.automatic.state]??data.automatic.state}.</p>
      <p>Последний расчёт: {data.automatic.lastDurationMs===null?'—':data.automatic.lastDurationMs+' мс'} · {data.automatic.lastSource==='automatic'?'автоматический':data.automatic.lastSource==='manual'?'ручной':'—'}.</p>
      {data.automatic.retryNotBefore&&<p>Автоматический повтор не ранее {new Date(data.automatic.retryNotBefore).toLocaleString('ru')}.</p>}
      <h3>Диагностика (с последнего снимка)</h3>
      <p>Сравнено выдач: {data.diagnostics.evaluated} · изменился топ-10: {data.diagnostics.changedTop10} · экспериментальных выдач: {data.diagnostics.experimentalServed}.</p>
      <p>Изменение порядка не доказывает улучшение рекомендаций. Дополнительные сигналы действуют только в v2; покрытие не равно полному удержанию, CTR сам по себе не даёт положительную поправку.</p>
    </>}
    <RecommendationAB />
  </section>;
}
