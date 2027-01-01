import type {RequestHandler} from 'express';

export const MAX_REPORT_ROWS=50_000;
export class AnalyticsBudgetError extends Error {
  readonly status=503;
  constructor(){super('Слишком много данных для оперативного отчёта. Выберите меньший период; большие отчёты требуют предварительной агрегации.');}
}
export function assertReportRows(count:number,limit=MAX_REPORT_ROWS){
  if(count>limit)throw new AnalyticsBudgetError();
}

/** One bounded token bucket per application; no per-user map, timers or queue.
 * Protects SQLite from a burst of expensive reports across both API versions. */
export function createReportBudget({capacity=12,perSecond=2,clock=Date.now}={}){
  if(!Number.isFinite(capacity)||capacity<1||!Number.isFinite(perSecond)||perSecond<=0)throw new Error('Invalid report budget');
  let tokens=capacity,last=clock();
  return {
    take(){
      const now=clock();
      const elapsed=Math.max(0,now-last);
      last=Math.max(last,now);
      tokens=Math.min(capacity,tokens+elapsed*perSecond/1000);
      if(tokens<1)return false;
      tokens--;return true;
    }
  };
}
export function createReportBudgetMiddleware():RequestHandler{
  const budget=createReportBudget();
  return (_req,res,next)=>{
    res.set('Cache-Control','private, no-store');
    if(!budget.take()){
      res.set('Retry-After','1').status(429).json({error:'Аналитика временно занята. Повторите запрос позже.'});
      return;
    }
    next();
  };
}
