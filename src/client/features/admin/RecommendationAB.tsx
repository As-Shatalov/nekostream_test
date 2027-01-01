import {useEffect,useRef,useState} from 'react';
import {api} from '../../api.ts';
type Metrics={impressions:number;viewers:number;clicks:number;credits:number;ctr:number|null;creditRate:number|null;watchSamples:number;meanWatchSeconds:number|null};
type Experiment={key:string;last:string;control:Metrics;treatment:Metrics;ready:boolean;ctrDelta:number|null;creditRateDelta:number|null};
type Report={available:boolean;period:{days:number;from:string;to:string};minimumImpressions:number;minimumViewers:number;experiments:Experiment[]};
const n=(x:number|null)=>x===null?'—':x.toLocaleString('ru-RU',{maximumFractionDigits:2});
export function RecommendationAB(){
  const [days,setDays]=useState(28),[report,setReport]=useState<Report|null>(null),[selected,setSelected]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const active=useRef<AbortController|null>(null);
  async function load(){
    if(active.current)return;
    const c=new AbortController();active.current=c;setBusy(true);setError('');setReport(null);
    const timer=window.setTimeout(()=>c.abort(),15000);
    try{
      const data=await api<Report>('/api/admin/analytics/recommendations/ab?days='+days,{signal:c.signal});
      if(active.current===c){setReport(data);setSelected(data.experiments[0]?.key??'');}
    }catch(e){if(active.current===c)setError(e instanceof Error?e.message:String(e));}
    finally{window.clearTimeout(timer);if(active.current===c){active.current=null;setBusy(false);}}
  }
  useEffect(()=>()=>{active.current?.abort();active.current=null;},[]);
  const exp=report?.experiments.find(e=>e.key===selected);
  const rows: {label:string;key:keyof Metrics}[]=[{label:'Показы',key:'impressions'},{label:'Ключи зрителей',key:'viewers'},{label:'Переходы',key:'clicks'},{label:'CTR (%)',key:'ctr'},{label:'Зачтённые просмотры',key:'credits'},{label:'Зачёты на показ (%)',key:'creditRate'},{label:'Сессии с доступным временем',key:'watchSamples'},{label:'Среднее время (сек.)',key:'meanWatchSeconds'}];
  return <section className="panel">
    <h3>A/B: контрольная и экспериментальная группы</h3>
    <p>Только подписанные сервером показы авторизованных зрителей. Учитываются показы старше 24 часов, чтобы окно перехода и зачёта успело завершиться.</p>
    <label>Период <select value={days} disabled={busy} onChange={e=>{setDays(Number(e.target.value));setReport(null);}}>{[7,28,90].map(d=><option key={d} value={d}>{d} дней</option>)}</select></label>
    <button className="secondary" disabled={busy} onClick={()=>void load()}>{busy?'Загрузка…':'Получить отчёт'}</button>
    {error&&<p role="alert">{error}</p>}
    {report&&!report.available&&<p>Превышен бюджет отчёта. Выберите меньший период.</p>}
    {report?.available&&!report.experiments.length&&<p>Зрелых экспериментальных показов пока нет.</p>}
    {report?.available&&exp&&<>
      <label>Конфигурация <select value={selected} onChange={e=>setSelected(e.target.value)}>{report.experiments.map(e=><option key={e.key} value={e.key}>{e.key.slice(0,12)} · {new Date(e.last).toLocaleString('ru')}</option>)}</select></label>
      <div className="table-wrap"><table><thead><tr><th>Метрика</th><th>Legacy / контроль</th><th>Watch quality / тест</th></tr></thead><tbody>
      {rows.map(row=><tr key={row.key}><td>{row.label}</td><td>{n(exp.control[row.key])}</td><td>{n(exp.treatment[row.key])}</td></tr>)}</tbody></table></div>
      {exp.ready?<p>Разница CTR: {n(exp.ctrDelta)} п.п. · разница зачётов на показ: {n(exp.creditRateDelta)} п.п.</p>:<p>Недостаточно данных для сравнения: минимум {report.minimumImpressions} показов и {report.minimumViewers} ключей зрителей в каждой группе.</p>}
      <p>Это наблюдаемые различия, не статистическая значимость и не доказательство улучшения. Время просмотра накопленное на момент отчёта; удержание здесь не измеряется.</p>
    </>}
  </section>;
}
