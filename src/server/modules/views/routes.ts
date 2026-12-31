import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { routeParam, fail } from '../../http/helpers.ts';
import { buildViewerKey } from './metrics.ts';
import { viewProgressSchema } from './validation.ts';

export function registerViewsRoutes(app:Express,{viewService,optionalUser,writeLimit}:Pick<RouteDependencies,'viewService'|'optionalUser'|'writeLimit'>) {
  app.post('/api/videos/:id/view',writeLimit,async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    try{
      const progress=viewProgressSchema.parse(req.body);
      const viewer=await optionalUser(req);
      const result=viewService.record({videoId:routeParam(req,'id'),viewer,viewerKey:buildViewerKey(req,viewer),progress});
      if(!result)return res.status(404).json({error:'Видео не найдено'});
      res.json(result);
    }catch(error){fail(res,error);}
  });
}
