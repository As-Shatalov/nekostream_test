import type {Express,Request} from 'express';
import type {RouteDependencies} from '../../http/route-dependencies.ts';
import {isRegionCode} from '../../region-policy.ts';
import {routeParam} from '../../http/helpers.ts';
import {AnalyticsBudgetError} from '../analytics/budget.ts';
import {experimentUpdateSchema,experimentPreviewSchema} from './experiment-policy.ts';
import {ExperimentConflict,type createExperimentStore} from './experiment-store.ts';
import type {createExperimentService} from './experiment-service.ts';
export function registerExperimentRoutes(app:Express,{requireRole,writeLimit,analyticsLimit,store,service}:Pick<RouteDependencies,'requireRole'|'writeLimit'|'analyticsLimit'>&{store:ReturnType<typeof createExperimentStore>;service:ReturnType<typeof createExperimentService>}){
  app.get('/api/admin/recommendations/experiment',...requireRole('admin'),(_req,res)=>{
    res.set('Cache-Control','private, no-store');res.json({regions:store.list(),liveAlgorithm:'legacy-v1'});
  });
  app.put('/api/admin/recommendations/experiment/:region',...requireRole('admin'),writeLimit,(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const region=routeParam(req,'region'),parsed=experimentUpdateSchema.safeParse(req.body);
    if(!isRegionCode(region)||!parsed.success||(region==='GLOBAL'&&parsed.data.settings.mode==='inherit'))return res.status(400).json({error:'Недопустимые параметры эксперимента'});
    try{return res.json({regions:store.update(region,parsed.data.revision,parsed.data.settings,(req as Request&{user:{id:string}}).user.id),liveAlgorithm:'legacy-v1'});}
    catch(error){if(error instanceof ExperimentConflict)return res.status(409).json({error:error.message});throw error;}
  });
  app.post('/api/admin/recommendations/experiment/preview',...requireRole('admin'),analyticsLimit,(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const parsed=experimentPreviewSchema.safeParse(req.body);
    if(!parsed.success)return res.status(400).json({error:'Некорректный запрос предпросмотра'});
    try{return res.json(service.preview(parsed.data.region,parsed.data.videoId,parsed.data.days));}
    catch(error){if(error instanceof AnalyticsBudgetError)return res.status(error.status).json({error:error.message});throw error;}
  });
}
