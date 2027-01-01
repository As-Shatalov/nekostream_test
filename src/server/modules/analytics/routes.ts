import {AnalyticsBudgetError} from './budget.ts';
import type {Express,Request,Response} from 'express';
import type {RouteDependencies} from '../../http/route-dependencies.ts';
import {routeParam} from '../../http/helpers.ts';
import {parseReportDays} from './period.ts';
import type {createReportingService} from './service.ts';

export function registerAnalyticsRoutes(app:Express,{requireAuth,requireRole,analyticsLimit,reporting}:Pick<RouteDependencies,'requireAuth'|'requireRole'|'analyticsLimit'>&{reporting:ReturnType<typeof createReportingService>}){
  function send(req:Request,res:Response,videoId?:string){
    res.set('Cache-Control','private, no-store');
    const days=parseReportDays(req.query.days);
    if(days===null)return res.status(400).json({error:'Допустимые периоды: 7, 28 или 90 дней'});
    // Never accept owner ID or global scope from the client.
    const ownerId=(req as Request&{user:{id:string}}).user.id;
    try{
      const result=reporting.report({ownerId,videoId},days);
      if(!result)return res.status(404).json({error:'Видео не найдено'});
      return res.json(result);
    }catch(error){
      if(error instanceof AnalyticsBudgetError)return res.status(error.status).json({error:error.message});
      throw error;
    }
  }
  app.get('/api/admin/analytics/report',...requireRole('admin'),analyticsLimit,(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const days=parseReportDays(req.query.days);
    if(days===null)return res.status(400).json({error:'Допустимые периоды: 7, 28 или 90 дней'});
    // Global scope is fixed by this protected route, not a query parameter.
    try{return res.json(reporting.report({platform:true},days));}
    catch(error){
      if(error instanceof AnalyticsBudgetError)return res.status(error.status).json({error:error.message});
      throw error;
    }
  });
  app.get('/api/studio/analytics/report',requireAuth,analyticsLimit,(req,res)=>send(req,res));
  app.get('/api/studio/videos/:id/analytics/report',requireAuth,analyticsLimit,(req,res)=>send(req,res,routeParam(req,'id')));
}
