import {AnalyticsBudgetError} from '../analytics/budget.ts';
import type {Express,Request,Response} from 'express';
import type {RouteDependencies} from '../../http/route-dependencies.ts';
import {routeParam,fail} from '../../http/helpers.ts';
import {QueueError} from '../processing/repository.ts';
import {StudioError} from './types.ts';
import {studioMetadataSchema,generateThumbnailSchema,selectThumbnailSchema} from './validation.ts';

type StudioRequest=Request&{user:{id:string;username:string}};
export function registerStudioRoutes(app:Express,{requireAuth,writeLimit,uploadLimit,studioService,processingService,analyticsService,getTranscoderRuntimeInfo,analyticsLimit}:Pick<RouteDependencies,'requireAuth'|'writeLimit'|'uploadLimit'|'studioService'|'processingService'|'analyticsService'|'getTranscoderRuntimeInfo'|'analyticsLimit'>){
  const actor=(req:Request)=>(req as StudioRequest).user;
  const guard=async(res:Response,work:()=>unknown,status=200)=>{
    res.set('Cache-Control','private, no-store');
    try{res.status(status).json(await work());}
    catch(error){fail(res,error,error instanceof StudioError||error instanceof QueueError||error instanceof AnalyticsBudgetError?error.status:400);}
  };
  app.get('/api/studio/videos',requireAuth,(req,res)=>guard(res,()=>studioService.list(actor(req).id)));
  app.get('/api/studio/videos/:id/thumbnails',requireAuth,(req,res)=>guard(res,()=>studioService.thumbnails(routeParam(req,'id'),actor(req).id)));
  app.post('/api/studio/videos/:id/thumbnails/generate',uploadLimit,writeLimit,requireAuth,(req,res)=>guard(res,()=>{
    const data=generateThumbnailSchema.parse(req.body);
    return studioService.generate(routeParam(req,'id'),actor(req).id,data.timestamp,data.select);
  },201));
  app.patch('/api/studio/videos/:id/thumbnail',writeLimit,requireAuth,(req,res)=>guard(res,()=>studioService.select(routeParam(req,'id'),actor(req).id,selectThumbnailSchema.parse(req.body).candidateId)));
  app.post('/api/studio/processing/:id/cancel',writeLimit,requireAuth,(req,res)=>{
    res.set('Cache-Control','private, no-store');
    try{const result=processingService.cancel(routeParam(req,'id'),actor(req));res.status(result.status==='cancelling'?202:200).json(result);}
    catch(error){fail(res,error,error instanceof QueueError?error.status:400);}
  });
  app.post('/api/studio/videos/:id/reprocess',uploadLimit,writeLimit,requireAuth,(req,res)=>guard(res,()=>processingService.reprocess(routeParam(req,'id'),actor(req)),202));
  app.get('/api/studio/videos/:id/status',requireAuth,(req,res)=>guard(res,()=>studioService.status(routeParam(req,'id'),actor(req).id)));
  app.patch('/api/studio/videos/:id',writeLimit,requireAuth,(req,res)=>guard(res,()=>studioService.update(routeParam(req,'id'),actor(req).id,studioMetadataSchema.parse(req.body))));
  app.get('/api/studio/transcoder',requireAuth,(_req,res)=>guard(res,()=>getTranscoderRuntimeInfo()));
  app.get('/api/studio/analytics',requireAuth,analyticsLimit,(req,res)=>guard(res,()=>analyticsService.channel(actor(req).id)));
  app.get('/api/studio/videos/:id/analytics',requireAuth,analyticsLimit,(req,res)=>guard(res,()=>{
    const result=analyticsService.read(routeParam(req,'id'),actor(req).id);
    if(!result)throw new StudioError(404,'Видео не найдено или принадлежит другому автору');
    return result;
  }));
}
