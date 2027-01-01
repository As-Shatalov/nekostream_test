import {MIN_QUALITY_PAIRS,type QualitySample} from './quality.ts';
import type {ComparisonReport} from './comparison.ts';
import type {RetentionReport} from './retention.ts';
import type {TrafficReport} from './traffic.ts';
export const MIN_INSIGHT_SESSIONS=100;
export const MIN_SOURCE_IMPRESSIONS=200;
export type CreatorInsight={
  kind:'comparison'|'coverage'|'traffic';title:string;observation:string;context:string;action:string;
  sample:number;rangeSeconds?:[number,number];
};
const fmt=(n:number)=>n.toFixed(1);
const time=(n:number)=>Math.floor(n/60)+':'+String(Math.floor(n%60)).padStart(2,'0');
export function buildCreatorInsights(quality:QualitySample,comparison:ComparisonReport|null,retention:RetentionReport|null,traffic:TrafficReport):CreatorInsight[]{
  const results:CreatorInsight[]=[];
  const baseline=comparison?.groups.find(g=>g.kind==='own'&&g.status==='ready')??comparison?.groups.find(g=>g.status==='ready');
  const actual=quality.averagePercentageViewed,reference=baseline?.sample?.averagePercentageViewed;
  if(quality.viewerVideoPairs>=MIN_QUALITY_PAIRS&&actual!==null&&reference!=null){
    const delta=actual-reference;
    const label=baseline?.kind==='own'?'своих похожих видео':'группы похожих публичных видео';
    results.push({kind:'comparison',title:Math.abs(delta)<5?'Просматриваемость близка к ориентиру':delta>0?'Просматриваемость выше ориентира':'Просматриваемость ниже ориентира',
      observation:`${fmt(actual)}% у этого ролика, ${fmt(reference)}% у ${label}.`,
      context:'Сравнение по времени просмотра, а не оценка художественного качества. Категория, длительность и период совпадают по правилам отбора; аудитория и возраст публикаций могут отличаться.',
      action:delta<=-5?'Посмотри график покрытия: проверь, где темп или содержание отличаются от ожиданий зрителей.':delta>=5?'Сравни структуру ролика с предыдущими работами и отметь удачные решения.':'Сохраняй подход, который подходит твоему формату, и наблюдай динамику.',
      sample:quality.viewerVideoPairs});
  }
  if(retention&&retention.sampleSessions>=MIN_INSIGHT_SESSIONS&&retention.durationSeconds>=60&&retention.points.length===100){
    // Compare adjacent 5% windows, not single noisy bins. No claim of exits.
    const windows=Array.from({length:20},(_,i)=>retention.points.slice(i*5,i*5+5).reduce((n,p)=>n+p.coveragePercent,0)/5);
    let at=1;
    for(let i=2;i<windows.length;i++)if(windows[i-1]-windows[i]>windows[at-1]-windows[at])at=i;
    const delta=windows[at-1]-windows[at];
    if(delta>=15){
      const start=retention.durationSeconds*at/20,end=retention.durationSeconds*(at+1)/20;
      results.push({kind:'coverage',title:'Участок с заметным снижением покрытия',
        observation:`${time(start)}–${time(end)}: покрытие ${fmt(windows[at])}% против ${fmt(windows[at-1])}% в предыдущем участке.`,
        context:'Это не число ушедших зрителей и не доказательство причины снижения. Перемотки и естественное завершение просмотра могут влиять на график.'+(retention.sampleLimited?' Использована ограниченная выборка последних измеренных сессий.':''),
        action:'Пересмотри этот фрагмент и переход к нему. Проверь, соответствует ли он ожиданиям аудитории.',
        sample:retention.sampleSessions,rangeSeconds:[start,end]});
    }
  }
  const sources=traffic.available?traffic.sources.filter(s=>s.impressions>=MIN_SOURCE_IMPRESSIONS&&s.ctr!==null).sort((a,b)=>b.ctr!-a.ctr!):[];
  if(sources.length>=2){
    const best=sources[0],last=sources.at(-1)!;
    const names={recommended:'Рекомендации',search:'Поиск',top:'Топ',related:'Похожие видео'};
    if(best.ctr!-last.ctr!>=3)results.push({kind:'traffic',title:'CTR различается между источниками',
      observation:`${names[best.source]}: ${fmt(best.ctr!)}%; ${names[last.source]}: ${fmt(last.ctr!)}%.`,
      context:'Разная аудитория, позиция карточки и неполный сбор показов могут объяснять разницу. Это наблюдение, не доказательство плохой обложки.',
      action:'Сравни, насколько название и обложка понятны зрителям из каждого источника. Не меняй их только ради CTR.',
      sample:Math.min(best.impressions,last.impressions)});
  }
  return results;
}
