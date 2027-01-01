import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {api} from '../../api.ts';
import {Stat,ErrorBox} from '../../components/common.tsx';

type Quality={viewerVideoPairs:number;creditedSessions:number;averageWatchSeconds:number|null;averagePercentageViewed:number|null};
type Report={
  period:{days:number;from:string;to:string;timezone:string};
  summary:{creditedViews:number;distinctViewerKeys:number;startedSessions:number;watchSecondsForStartedSessions:number};
  daily:{day:string;creditedViews:number}[];
  topVideos:{id:string;title:string;creditedViews:number}[];
  quality:{overall:Quality;durationBands:(Quality&{band:string})[]};
  recommendationSignal?:{mode:string;sufficient:boolean;minimumPairs:number}|null;
};
const fmt=(n:number)=>n.toLocaleString('ru-RU',{maximumFractionDigits:1});
const time=(n:number|null)=>n===null?'—':n>=3600?fmt(n/3600)+' ч':n>=60?fmt(n/60)+' мин':fmt(n)+' сек';
const percent=(n:number|null)=>n===null?'—':fmt(n)+'%';
const bands:Record<string,string>={under_60s:'До 1 мин', '1_to_5min':'1–5 мин','5_to_20min':'5–20 мин','20min_plus':'От 20 мин'};

export function AnalyticsReport({endpoint,title='Аналитика за период',showTop=false}:{endpoint:string;title?:string;showTop?:boolean}){
  const [days,setDays]=useState(28),[refresh,setRefresh]=useState(0);
  const [result,setResult]=useState<{key:string;data:Report}|null>(null);
  const [failure,setFailure]=useState<{key:string;message:string}|null>(null);
  const key=endpoint+'?days='+days+'&refresh='+refresh;
  const report=result?.key===key?result.data:null;
  const error=failure?.key===key?failure.message:'';
  useEffect(()=>{
    const controller=new AbortController();
    api<Report>(endpoint+'?days='+days,{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted)setResult({key,data});})
      .catch(e=>{if(!controller.signal.aborted)setFailure({key,message:e.message});});
    return ()=>controller.abort();
  },[endpoint,days,refresh,key]);
  const max=Math.max(1,...(report?.daily.map(d=>d.creditedViews)??[]));
  return <section className="panel" style={{marginBottom:16}}>
    <div className="panel-heading"><div><h2>{title}</h2><p>Зачтённые просмотры и качество просмотра. UTC, текущий день неполный.</p></div><button type="button" onClick={()=>setRefresh(v=>v+1)}>Обновить</button></div>
    <nav className="segmented" aria-label="Период аналитики">{[7,28,90].map(d=><button type="button" key={d} className={d===days?'on':''} aria-pressed={d===days} onClick={()=>setDays(d)}>{d} дней</button>)}</nav>
    {error?<ErrorBox message={error}/>:!report?<p role="status">Загрузка отчёта…</p>:<>
      <div className="stat-grid" style={{marginTop:16}}>
        <Stat n={report.summary.creditedViews} label="Зачтённые просмотры"/>
        <Stat n={report.summary.distinctViewerKeys} label="Различные ключи зрителей"/>
        <Stat n={time(report.summary.watchSecondsForStartedSessions)} label="Время сессий, начатых за период"/>
        <Stat n={percent(report.quality.overall.averagePercentageViewed)} label="Оценка среднего % просмотра"/>
        <Stat n={time(report.quality.overall.averageWatchSeconds)} label="Среднее время на пару зритель–видео"/>
        <Stat n={report.quality.overall.viewerVideoPairs} label="Пар зритель–видео в выборке"/>
      </div>
      <h3>Динамика зачтённых просмотров</h3>
      <svg viewBox="0 0 640 160" width="100%" role="img" aria-label="График зачтённых просмотров по дням">
        <line x1="0" x2="640" y1="140" y2="140" stroke="currentColor" opacity=".3"/>
        {report.daily.map((d,i)=>{const w=640/report.daily.length,h=d.creditedViews/max*130;return <rect key={d.day} x={i*w+1} y={140-h} width={Math.max(1,w-2)} height={h} fill="currentColor" opacity=".65"><title>{d.day}: {d.creditedViews}</title></rect>;})}
        <text x="0" y="156" fontSize="12" fill="currentColor">{report.daily[0]?.day}</text><text x="640" y="156" textAnchor="end" fontSize="12" fill="currentColor">{report.daily.at(-1)?.day}</text>
      </svg>
      <details><summary>Числа по дням</summary><div className="table-wrap"><table><thead><tr><th>Дата UTC</th><th>Просмотры</th></tr></thead><tbody>{report.daily.map(d=><tr key={d.day}><td>{d.day}</td><td>{fmt(d.creditedViews)}</td></tr>)}</tbody></table></div></details>
      <h3>Просматриваемость по длительности</h3>
      <div className="table-wrap"><table><thead><tr><th>Длительность видео</th><th>Средний %</th><th>Среднее время</th><th>Выборка</th></tr></thead><tbody>{report.quality.durationBands.map(b=><tr key={b.band}><td>{bands[b.band]??b.band}</td><td>{percent(b.averagePercentageViewed)}</td><td>{time(b.averageWatchSeconds)}</td><td>{b.viewerVideoPairs}</td></tr>)}</tbody></table></div>
      <p>Процент — оценка по времени с ограничением до 100%, а не доля уникальных кадров. Повторные зачтённые сессии одной пары зритель–видео усредняются. Ключи зрителей приблизительны; выборка может меняться при обновлении сессий.</p>
      {report.recommendationSignal&&<p><strong>Сигнал рекомендаций:</strong> {report.recommendationSignal.sufficient?'Минимальная выборка собрана; для эксперимента ещё требуется сопоставимый эталон.':'Недостаточно данных (нужно не менее '+report.recommendationSignal.minimumPairs+' пар).'} Влияние на выдачу отключено.</p>}
      {showTop&&<><h3>Популярные видео</h3>{report.topVideos.length?<div className="table-wrap"><table><thead><tr><th>Видео</th><th>Просмотры</th></tr></thead><tbody>{report.topVideos.map(v=><tr key={v.id}><td><Link to={'/studio/videos/'+encodeURIComponent(v.id)+'/analytics'}>{v.title}</Link></td><td>{fmt(v.creditedViews)}</td></tr>)}</tbody></table></div>:<p>Пока нет зачтённых просмотров.</p>}</>}
    </>}
  </section>;
}
