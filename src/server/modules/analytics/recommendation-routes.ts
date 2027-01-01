import type {Express,Request} from 'express';
import {parseReportDays,type ReportDays} from './period.ts';
import type {readRecommendationAB} from './recommendation-ab-report.ts';
import type {RouteDependencies} from '../../http/route-dependencies.ts';
import {recommendationSettingsSchema,RefreshCooldownError,type createRecommendationIntegration} from './recommendation-integration.ts';

export function registerRecommendationAnalyticsRoutes(app:Express,{requireRole,writeLimit,audit,integration,analyticsLimit,abReport}:
  Pick<RouteDependencies,'requireRole'|'writeLimit'|'audit'|'analyticsLimit'>&{integration:ReturnType<typeof createRecommendationIntegration>;abReport:(days:ReportDays)=>ReturnType<typeof readRecommendationAB>}){
  const path='/api/admin/analytics/recommendations';
  const actor=(req:Request)=>(req as Request&{user:{id:string}}).user.id;
  app.get(path,...requireRole('admin'),(_req,res)=>{
    res.set('Cache-Control','private, no-store');return res.json(integration.status());
  });
  app.get(path+'/ab',...requireRole('admin'),analyticsLimit,(req,res)=>{
    const days=parseReportDays(req.query.days);
    if(days===null)return res.status(400).json({error:'Допустимые периоды: 7, 28, 90 дней'});
    return res.json(abReport(days));
  });
  app.patch(path,...requireRole('admin'),writeLimit,(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const parsed=recommendationSettingsSchema.safeParse(req.body);
    if(!parsed.success)return res.status(400).json({error:'Недопустимый режим, вес, процент эксперимента (0–10) или настройка автообновления'});
    return res.json(integration.update(parsed.data,(previous,next)=>audit(actor(req),'admin.recommendations.settings','recommendation_analytics','settings',{previous,next})));
  });
  app.post(path+'/refresh',...requireRole('admin'),writeLimit,(req,res)=>{
    res.set('Cache-Control','private, no-store');
    try{
      const result=integration.refresh();
      audit(actor(req),'admin.recommendations.refresh','recommendation_analytics',result.region,{status:result.snapshot.status,features:result.snapshot.features});
      return res.json(result);
    }catch(error){
      if(error instanceof RefreshCooldownError)return res.set('Retry-After',String(error.retryAfter)).status(429).json({error:error.message});
      throw error;
    }
  });
}
