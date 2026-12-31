import type {Express,Request} from 'express';
import type {RouteDependencies} from '../../http/route-dependencies.ts';
import {EngagementError,type Actor} from '../engagement/types.ts';
import {reactionSchema} from '../engagement/validation.ts';
import {routeParam,fail} from '../../http/helpers.ts';
type AuthenticatedRequest=Request&{user:Actor};
export function registerSocialRoutes(app:Express,{requireAuth,writeLimit,videoReactionService,collectionService}:Pick<RouteDependencies,'requireAuth'|'writeLimit'|'videoReactionService'|'collectionService'>){
  app.post('/api/videos/:id/reaction',writeLimit,requireAuth,(req,res)=>{
    try{res.json(videoReactionService.set(routeParam(req,'id'),(req as AuthenticatedRequest).user,reactionSchema.parse(req.body).reaction));}
    catch(error){fail(res,error,error instanceof EngagementError?error.status:400);}
  });
  for(const kind of ['favorite','watch-later'] as const){
    app.post('/api/videos/:id/'+kind,writeLimit,requireAuth,(req,res)=>{
      res.set('Cache-Control','private, no-store');
      try{res.json(collectionService.toggle(kind,routeParam(req,'id'),(req as AuthenticatedRequest).user));}
      catch(error){fail(res,error,error instanceof EngagementError?error.status:400);}
    });
  }
  app.post('/api/creators/:id/follow',writeLimit,requireAuth,(req,res)=>{
    res.set('Cache-Control','private, no-store');
    try{res.json(collectionService.follow(routeParam(req,'id'),(req as AuthenticatedRequest).user));}
    catch(error){fail(res,error,error instanceof EngagementError?error.status:400);}
  });
}
