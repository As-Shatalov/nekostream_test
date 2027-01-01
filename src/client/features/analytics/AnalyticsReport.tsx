import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {api} from '../../api.ts';
import {Stat,ErrorBox} from '../../components/common.tsx';

type TrafficCounts={impressions:number;clicks:number;creditedViews:number;ctr:number|null};
const trafficNames:Record<string,string>={recommended:'Рекомендации',search:'Поиск',top:'Топ видео',related:'Похожие видео'};
type Quality={viewerVideoPairs:number;creditedSessions:number;averageWatchSeconds:number|null;averagePercentageViewed:number|null};
type Report={
  period:{days:number;from:string;to:string;timezone:string};
  summary:{creditedViews:number;distinctViewerKeys:number;startedSessions:number;watchSecondsForStartedSessions:number};
  daily:{day:string;creditedViews:number}[];
  topVideos:{id:string;title:string;creditedViews:number}[];
  quality:{overall:Quality;durationBands:(Quality&{band:string})[]};
  retention?:{sampleSessions:number;sampleLimited:boolean;durationSeconds:number;averageCoveragePercent:number|null;points:{percent:number;coveragePercent:number}[]}|null;
  traffic?:{available:boolean;reason?:string;overall:TrafficCounts|null;sources:(TrafficCounts&{source:string})[]};
  comparison?:{category:string;minDuration:number;maxDuration:number;groups:{kind:'own'|'peers';status:'ready'|'insufficient'|'budget'|'ineligible';videoCount:number|null;sample:Quality|null}[]}|null;
  insights?:{kind:string;title:string;observation:string;context:string;action:string;sample:number;rangeSeconds?:[number,number]}[];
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
    let disposed=false;
    const timeout=window.setTimeout(()=>controller.abort(),15_000);
    api<Report>(endpoint+'?days='+days,{signal:controller.signal})
      .then(data=>{if(!disposed&&!controller.signal.aborted){setFailure(null);setResult({key,data});}})
      .catch(e=>{if(!disposed)setFailure({key,message:controller.signal.aborted?'Сервер не ответил за 15 секунд. Повторите запрос.':e.message});})
      .finally(()=>window.clearTimeout(timeout));
    return ()=>{disposed=true;window.clearTimeout(timeout);controller.abort();};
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
      {report.comparison&&<section>
        <h3>Как выступает этот ролик?</h3>
        <p>Ориентиры: категория «{report.comparison.category}», длительность от {time(report.comparison.minDuration)} до {time(report.comparison.maxDuration)}, тот же период отчёта. Это не рейтинг качества творчества.</p>
        <div className="table-wrap"><table><thead><tr><th>Группа</th><th>Средний % просмотра</th><th>Среднее время</th><th>Видео / пары</th></tr></thead><tbody>
          <tr><td>Это видео</td><td>{percent(report.quality.overall.averagePercentageViewed)}</td><td>{time(report.quality.overall.averageWatchSeconds)}</td><td>1 / {fmt(report.quality.overall.viewerVideoPairs)}</td></tr>
          {report.comparison.groups.map(g=><tr key={g.kind}><td>{g.kind==='own'?'Свои похожие видео':'Похожие публичные видео'}</td>{g.status==='ready'&&g.sample?<><td>{percent(g.sample.averagePercentageViewed)}</td><td>{time(g.sample.averageWatchSeconds)}</td><td>{fmt(g.videoCount??0)} / {fmt(g.sample.viewerVideoPairs)}</td></>:<td colSpan={3}>{g.status==='budget'?'Выборка слишком велика для оперативного отчёта.':g.status==='ineligible'?'Недоступно для этого видео.':'Пока недостаточно данных.'}</td>}</tr>)}
        </tbody></table></div>
        {report.quality.overall.viewerVideoPairs<20&&<p>Для сравнения результатов нужно не менее 20 пар зритель–видео у этого ролика.</p>}
        <details><summary>Как выбираются похожие видео?</summary><p>До 100 недавних публикаций той же категории и близкой длительности. В каждой — не менее 20 пар зритель–видео с зачтёнными просмотрами. Для своего канала нужны 3 подходящих ролика, для общей группы — 10 роликов не менее чем 5 других авторов. Публичная группа учитывает текущие региональные ограничения. Сравнение взвешено по парам зритель–видео, поэтому ролики с большей аудиторией имеют больший вес. Возраст публикации, позиция выдачи и состав аудитории не учитываются.</p></details>
      </section>}
      {report.insights&&report.retention&&<section>
        <h3>Что можно проверить или улучшить</h3>
        {report.insights.length?report.insights.map(i=><article key={i.kind} style={{padding:'12px 0',borderBottom:'1px solid rgba(128,128,128,.25)'}}>
          <h4>{i.title}</h4><p>{i.observation}</p><p><strong>Что попробовать:</strong> {i.action}</p>
          <details><summary>Почему система это предлагает?</summary><p>{i.context}</p><p>Размер выборки: {fmt(i.sample)} ({i.kind==='comparison'?'пар зритель–видео':i.kind==='coverage'?'измеренных сессий':'показов в меньшей группе'}).</p></details>
        </article>):<p>Пока нет достаточно выраженных наблюдений для подсказок. Можно изучать графики и вернуться к сравнению после накопления данных.</p>}
        <p>Подсказки необязательны, не меняют видео и не влияют на рекомендации.</p>
      </section>}
      {report.traffic&&<section>
        <h3>Охват и источники переходов</h3>
        {!report.traffic.available||!report.traffic.overall?<p>Слишком большая выборка показов. Выберите меньший период.</p>:<>
          <div className="stat-grid">
            <Stat n={report.traffic.overall.impressions} label="Измеренные показы"/>
            <Stat n={report.traffic.overall.clicks} label="Переходы по показам"/>
            <Stat n={percent(report.traffic.overall.ctr)} label="CTR обложек"/>
            <Stat n={report.traffic.overall.creditedViews} label="Зачтённые просмотры после переходов"/>
          </div>
          <div className="table-wrap"><table><thead><tr><th>Источник</th><th>Показы</th><th>Переходы</th><th>CTR</th><th>Зачтённые</th></tr></thead><tbody>
            {report.traffic.sources.map(s=><tr key={s.source}><td>{trafficNames[s.source]??s.source}</td><td>{fmt(s.impressions)}</td><td>{fmt(s.clicks)}</td><td>{percent(s.ctr)}</td><td>{fmt(s.creditedViews)}</td></tr>)}
          </tbody></table></div>
          <p>Показ — не менее половины обложки на экране в течение секунды. CTR = переходы / измеренные показы. Зачёты относятся к когорте показов, а не к дате самого просмотра. Прямые открытия, неподтверждённые переходы и потерянные события не входят в эти числа. Данные экспериментальные, не влияют на рекомендации.</p>
        </>}
      </section>}
      <h3>Динамика зачтённых просмотров</h3>
      <svg viewBox="0 0 640 160" width="100%" role="img" aria-label="График зачтённых просмотров по дням">
        <line x1="0" x2="640" y1="140" y2="140" stroke="currentColor" opacity=".3"/>
        {report.daily.map((d,i)=>{const w=640/report.daily.length,h=d.creditedViews/max*130;return <rect key={d.day} x={i*w+1} y={140-h} width={Math.max(1,w-2)} height={h} fill="currentColor" opacity=".65"><title>{d.day}: {d.creditedViews}</title></rect>;})}
        <text x="0" y="156" fontSize="12" fill="currentColor">{report.daily[0]?.day}</text><text x="640" y="156" textAnchor="end" fontSize="12" fill="currentColor">{report.daily.at(-1)?.day}</text>
      </svg>
      <details><summary>Числа по дням</summary><div className="table-wrap"><table><thead><tr><th>Дата UTC</th><th>Просмотры</th></tr></thead><tbody>{report.daily.map(d=><tr key={d.day}><td>{d.day}</td><td>{fmt(d.creditedViews)}</td></tr>)}</tbody></table></div></details>
      {report.retention&&<section>
        <h3>Удержание: покрытие участков видео</h3>
        {report.retention.sampleSessions===0?<p>Нет измеренных сессий за период. Старые просмотры не содержат данных по участкам.</p>:<>
          <div className="stat-grid"><Stat n={percent(report.retention.averageCoveragePercent)} label="Средняя доля покрытой длительности"/><Stat n={report.retention.sampleSessions} label="Измеренные сессии"/></div>
          <svg viewBox="0 0 640 180" width="100%" role="img" aria-label="Средняя доля просмотренного участка по позиции видео">
            {[0,25,50,75,100].map(v=><g key={v}><line x1="38" x2="630" y1={150-v*1.35} y2={150-v*1.35} stroke="currentColor" opacity=".18"/><text x="32" y={154-v*1.35} textAnchor="end" fontSize="11" fill="currentColor">{v}%</text></g>)}
            <polyline fill="none" stroke="currentColor" strokeWidth="2" points={report.retention.points.map((p,i)=>(38+(i+.5)*592/100)+','+(150-p.coveragePercent*1.35)).join(' ')}/>
            <text x="38" y="171" fontSize="11" fill="currentColor">0:00</text><text x="630" y="171" textAnchor="end" fontSize="11" fill="currentColor">{time(report.retention.durationSeconds)}</text>
          </svg>
          <details><summary>Числа по участкам</summary><div className="table-wrap"><table><thead><tr><th>Конец участка</th><th>Среднее покрытие</th></tr></thead><tbody>{report.retention.points.map(p=><tr key={p.percent}><td>{time(report.retention!.durationSeconds*p.percent/100)}</td><td>{percent(p.coveragePercent)}</td></tr>)}</tbody></table></div></details>
          {report.retention.sampleSessions<20&&<p>Малая выборка: выводы предварительные.</p>}
          {report.retention.sampleLimited&&<p>Показаны последние 5000 измеренных сессий периода.</p>}
          <p>Каждая точка — средняя доля покрытого участка среди измеренных сессий, включая незачтённые. Перемотка не добавляет покрытие, повтор участка не увеличивает его. Это оценка по данным плеера, не точное число зрителей, покинувших видео.</p>
        </>}
      </section>}
      <h3>Просматриваемость по длительности</h3>
      <div className="table-wrap"><table><thead><tr><th>Длительность видео</th><th>Средний %</th><th>Среднее время</th><th>Выборка</th></tr></thead><tbody>{report.quality.durationBands.map(b=><tr key={b.band}><td>{bands[b.band]??b.band}</td><td>{percent(b.averagePercentageViewed)}</td><td>{time(b.averageWatchSeconds)}</td><td>{b.viewerVideoPairs}</td></tr>)}</tbody></table></div>
      <p>Процент — оценка по времени с ограничением до 100%, а не доля уникальных кадров. Повторные зачтённые сессии одной пары зритель–видео усредняются. Ключи зрителей приблизительны; выборка может меняться при обновлении сессий.</p>
      {report.recommendationSignal&&<p><strong>Сигнал рекомендаций:</strong> {report.recommendationSignal.sufficient?'Минимальная выборка собрана. Сравнительные отчёты пока не являются проверенным эталоном для ранжирования.':'Недостаточно данных (нужно не менее '+report.recommendationSignal.minimumPairs+' пар).'} Влияние на выдачу отключено.</p>}
      {showTop&&<><h3>Популярные видео</h3>{report.topVideos.length?<div className="table-wrap"><table><thead><tr><th>Видео</th><th>Просмотры</th></tr></thead><tbody>{report.topVideos.map(v=><tr key={v.id}><td><Link to={'/studio/videos/'+encodeURIComponent(v.id)+'/analytics'}>{v.title}</Link></td><td>{fmt(v.creditedViews)}</td></tr>)}</tbody></table></div>:<p>Пока нет зачтённых просмотров.</p>}</>}
    </>}
  </section>;
}
