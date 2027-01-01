import {useEffect,useRef,useState,type FormEvent} from 'react';
import {api} from '../../api.ts';

type Mode='off'|'preview'|'inherit';
type Policy={region:string;mode:Mode;absoluteWeight:number;maxAdjustment:number;revision:number;updatedAt:string|null};
type Effective={region:string;mode:'off'|'preview';version:string;absoluteWeight:number;maxAdjustment:number;globalRevision:number;localRevision:number};
type RegionRow={policy:Policy;effective:Effective};
type PolicyResponse={regions:RegionRow[];liveAlgorithm:string};
type Sample={pairs:number;percentage:number|null;seconds:number|null};
type Preview={status:'disabled'|'ineligible'|'insufficient'|'ready';policy:Effective;liveAlgorithm:string;liveRankingChanged:false;instanceRegion:string;discoveryFilterActive:boolean;adjustment:number|null;sample?:Sample;reference?:Sample};
const path='/api/admin/recommendations/experiment';
const labels:Record<string,string>={GLOBAL:'Общие настройки',EU:'Европейский союз',RU:'Россия',OTHER:'Остальные страны'};
const num=(n:number|null)=>n===null?'—':n.toLocaleString('ru-RU',{maximumFractionDigits:2});

export function RecommendationExperiment(){
  const [data,setData]=useState<PolicyResponse|null>(null);
  const [region,setRegion]=useState('GLOBAL');
  const [mode,setMode]=useState<Mode>('off');
  const [weight,setWeight]=useState('0.5'),[limit,setLimit]=useState('0.25');
  const [videoId,setVideoId]=useState(''),[days,setDays]=useState(28);
  const [preview,setPreview]=useState<Preview|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const active=useRef<AbortController|null>(null);
  const row=data?.regions.find(r=>r.policy.region===region);
  const revision=row?.policy.revision;
  useEffect(()=>{
    if(row){setMode(row.policy.mode);setWeight(String(row.policy.absoluteWeight));setLimit(String(row.policy.maxAdjustment));}
    setPreview(null);
  },[region,revision]);
  function run<T>(work:(signal:AbortSignal)=>Promise<T>,done:(result:T)=>void){
    if(active.current)return;
    const controller=new AbortController();active.current=controller;
    setBusy(true);setError('');setMessage('');
    const timeout=window.setTimeout(()=>controller.abort(),15000);
    void work(controller.signal).then(result=>{
      if(active.current===controller&&!controller.signal.aborted)done(result);
    }).catch(e=>{
      if(active.current===controller)setError(controller.signal.aborted?'Сервер не ответил вовремя. Обновите настройки перед повтором.':e.message);
    }).finally(()=>{
      window.clearTimeout(timeout);
      if(active.current===controller){active.current=null;setBusy(false);}
    });
  }
  function load(){run(signal=>api<PolicyResponse>(path,{signal}),result=>{setData(result);setPreview(null);const selected=result.regions.find(r=>r.policy.region===region);if(selected){setMode(selected.policy.mode);setWeight(String(selected.policy.absoluteWeight));setLimit(String(selected.policy.maxAdjustment));}});}
  useEffect(()=>{load();return ()=>{const controller=active.current;active.current=null;controller?.abort();};},[]);
  const dirty=!!row&&(mode!==row.policy.mode||Number(weight)!==row.policy.absoluteWeight||Number(limit)!==row.policy.maxAdjustment);
  function save(event:FormEvent){
    event.preventDefault();if(!row||busy)return;
    if(!weight.trim()||!limit.trim()||!Number.isFinite(Number(weight))||!Number.isFinite(Number(limit))||Number(weight)<0||Number(weight)>1||Number(limit)<0||Number(limit)>.25){setError('Проверьте диапазоны параметров.');return;}
    if(region==='GLOBAL'&&mode!==row.policy.mode&&!window.confirm('Изменить глобальный режим? Это затронет все регионы и может разрешить или остановить отдельно включённый пилот.'))return;
    run(signal=>api<PolicyResponse>(path+'/'+region,{method:'PUT',signal,body:JSON.stringify({revision:row.policy.revision,settings:{mode,absoluteWeight:Number(weight),maxAdjustment:Number(limit)}})}),result=>{
      setData(result);setPreview(null);setMessage('Настройки сохранены. Пилот учитывает действующий профиль и общий выключатель.');
    });
  }
  function calculate(event:FormEvent){
    event.preventDefault();if(!videoId.trim()||dirty||busy)return;
    setPreview(null);
    run(signal=>api<Preview>(path+'/preview',{method:'POST',signal,body:JSON.stringify({region,videoId:videoId.trim(),days})}),setPreview);
  }
  return <section className="panel">
    <div className="panel-heading"><div><h2>Экспериментальные рекомендации</h2><p>Базовый алгоритм: {data?.liveAlgorithm??'legacy-v1'}. Ручной предпросмотр сам по себе не изменяет порядок видео у зрителей.</p></div><button type="button" className="secondary" disabled={busy} onClick={load}>Обновить</button></div>
    {error&&<p role="alert" className="danger">{error}</p>}
    {message&&<p role="status">{message}</p>}
    {data&&row?<fieldset disabled={busy}>
      <label>Регион настроек<select value={region} onChange={e=>{setRegion(e.target.value);setPreview(null);}}>{data.regions.map(r=><option key={r.policy.region} value={r.policy.region}>{labels[r.policy.region]??r.policy.region} ({r.policy.region})</option>)}</select></label>
      <p>Действующий режим эксперимента: <strong>{row.effective.mode==='preview'?'Ручной предпросмотр':'Выключен'}</strong>. Ревизия: {row.policy.revision}. Глобальная ревизия: {row.effective.globalRevision}.</p>
      <p>Глобальное отключение имеет приоритет над любыми региональными настройками, включая пилот ниже. Регион здесь выбирает параметры, а не место проживания зрителей или хранилище статистики.</p>
      <form onSubmit={save}>
        <label>Режим<select value={mode} onChange={e=>{setMode(e.target.value as Mode);setPreview(null);}}>{region!=='GLOBAL'&&<option value="inherit">Наследовать общие настройки</option>}<option value="off">Выключен</option><option value="preview">Ручной предпросмотр</option></select></label>
        {mode!=='inherit'&&<div className="profile-settings-modern">
          <label>Вес абсолютного времени просмотра (0–1)<input type="number" min={0} max={1} step="0.01" required value={weight} onChange={e=>{setWeight(e.target.value);setPreview(null);}}/></label>
          <label>Предельная поправка к рейтингу (0–0,25)<input type="number" min={0} max={.25} step="0.01" required value={limit} onChange={e=>{setLimit(e.target.value);setPreview(null);}}/></label>
        </div>}
        <p>Вес процента просмотра = 1 минус вес абсолютного времени. Эффективные сохранённые значения: {num(row.effective.absoluteWeight)} / {num(1-row.effective.absoluteWeight)}, предел {num(row.effective.maxAdjustment)}.</p>
        <button className="primary" type="submit" disabled={!dirty||busy}>Сохранить параметры</button>
      </form>
      <hr/>
      <form onSubmit={calculate}>
        <h3>Проверить сигнал на видео</h3>
        <p>Расчёт использует сохранённые настройки и существующие обезличенные данные этого экземпляра. Он не запускает ранжирование и не записывает новые просмотры.</p>
        <label>ID публичного видео<input required maxLength={100} value={videoId} onChange={e=>{setVideoId(e.target.value);setPreview(null);}}/></label>
        <label>Период<select value={days} onChange={e=>{setDays(Number(e.target.value));setPreview(null);}}>{[7,28,90].map(d=><option key={d} value={d}>{d} дней</option>)}</select></label>
        <button className="secondary" type="submit" disabled={busy||dirty||!videoId.trim()||row.effective.mode!=='preview'}>Рассчитать поправку</button>
        {dirty&&<p>Сначала сохраните параметры.</p>}
      </form>
    </fieldset>:<p role="status">{busy?'Загрузка настроек…':'Настройки пока не загружены.'}</p>}
    {preview&&<section aria-live="polite">
      <h3>Результат предпросмотра</h3>
      <p>Данные текущего экземпляра: {preview.instanceRegion}; фильтр выдачи {preview.discoveryFilterActive?'включён':'выключен'}. Профиль параметров: {preview.policy.region}, версия {preview.policy.version}.</p>
      {preview.status==='ready'&&preview.sample&&preview.reference?<><p><strong>Поправка: {preview.adjustment!==null&&preview.adjustment>0?'+':''}{preview.adjustment?.toFixed(4)}</strong></p><div className="table-wrap"><table><thead><tr><th>Показатель</th><th>Видео</th><th>Ориентир</th></tr></thead><tbody><tr><td>Пары зритель–видео</td><td>{num(preview.sample.pairs)}</td><td>{num(preview.reference.pairs)}</td></tr><tr><td>Среднее время (сек.)</td><td>{num(preview.sample.seconds)}</td><td>{num(preview.reference.seconds)}</td></tr><tr><td>Средний процент</td><td>{num(preview.sample.percentage)}%</td><td>{num(preview.reference.percentage)}%</td></tr></tbody></table></div></>:<p>{preview.status==='disabled'?'Эксперимент выключен.':preview.status==='ineligible'?'Видео недоступно для этого эксперимента.':'Пока недостаточно подходящих данных или превышен бюджет эталонной выборки.'}</p>}
      <p>Не является прогнозом позиции, охвата или качества видео. Сам ручной расчёт не изменил выдачу.</p>
    </section>}
  </section>;
}
