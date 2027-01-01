import type {Express} from 'express';
import type {RouteDependencies} from '../../http/route-dependencies.ts';
import {rateLimit} from 'express-rate-limit';
import {createReportBudget} from './budget.ts';
import {buildViewerKey} from '../views/metrics.ts';
import {trafficBatchSchema,type createTrafficCollector} from './traffic.ts';

export function registerTrafficRoutes(app:Express,{optionalUser,collector}:Pick<RouteDependencies,'optionalUser'>&{collector:ReturnType<typeof createTrafficCollector>}){
  // Separate from the playback write limiter. Global budget runs first, so
  // the per-IP store only sees admitted requests.
  const budget=createReportBudget({capacity:12,perSecond:4});
  const ipLimit=rateLimit({windowMs:60000,limit:30,standardHeaders:'draft-8',legacyHeaders:false});
  app.post('/api/analytics/traffic',(req,res,next)=>{
    res.set('Cache-Control','private, no-store');
    if(!budget.take()){res.set('Retry-After','1').status(429).json({error:'Сбор показов временно занят'});return;}
    next();
  },ipLimit,async(req,res)=>{
    const parsed=trafficBatchSchema.safeParse(req.body);
    if(!parsed.success)return res.status(400).json({error:'Некорректный пакет показов'});
    const viewer=await optionalUser(req);
    return res.json(collector.record(parsed.data.events,buildViewerKey(req,viewer),viewer?.id));
  });
}
