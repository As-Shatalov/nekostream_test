import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { routeParam } from '../../http/helpers.ts';
import { readFeedQuery, readSearchQuery, readTopWindow } from './validation.ts';

export function registerVideosRoutes(app:Express,{videoService,optionalUser}:Pick<RouteDependencies,'videoService'|'optionalUser'>) {
  app.get('/api/videos',async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const viewer=await optionalUser(req);
    res.json(await videoService.feed(readFeedQuery(req.query),viewer));
  });
  app.get('/api/videos/top',async(req,res)=>{
    res.json(await videoService.top(readTopWindow(req.query)));
  });
  app.get('/api/search',async(req,res)=>{
    res.json(await videoService.search(readSearchQuery(req.query)));
  });
  app.get('/api/videos/:id',async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const viewer=await optionalUser(req);
    const result=await videoService.detail(routeParam(req,'id'),viewer);
    if(!result)return res.status(404).json({error:'Видео не найдено'});
    res.json(result);
  });
}
