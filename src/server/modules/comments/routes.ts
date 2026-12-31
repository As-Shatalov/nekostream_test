import type {Express,Request} from 'express';
import type {RouteDependencies} from '../../http/route-dependencies.ts';
import {routeParam,fail} from '../../http/helpers.ts';
import {EngagementError,type Actor} from '../engagement/types.ts';
import {reactionSchema} from '../engagement/validation.ts';
import {commentSchema} from './validation.ts';

type AuthenticatedRequest=Request&{user:Actor};
export function registerCommentsRoutes(app:Express,{commentService,optionalUser,requireAuth,writeLimit}:Pick<RouteDependencies,'commentService'|'optionalUser'|'requireAuth'|'writeLimit'>) {
  app.get('/api/videos/:id/comments',async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    try{res.json(commentService.list(routeParam(req,'id'),await optionalUser(req)));}
    catch(error){fail(res,error,error instanceof EngagementError?error.status:400);}
  });
  app.post('/api/videos/:id/comments',writeLimit,requireAuth,(req,res)=>{
    try{res.status(201).json(commentService.create(routeParam(req,'id'),(req as AuthenticatedRequest).user,commentSchema.parse(req.body)));}
    catch(error){fail(res,error,error instanceof EngagementError?error.status:400);}
  });
  app.post('/api/comments/:id/reaction',writeLimit,requireAuth,(req,res)=>{
    try{res.json(commentService.react(routeParam(req,'id'),(req as AuthenticatedRequest).user,reactionSchema.parse(req.body).reaction));}
    catch(error){fail(res,error,error instanceof EngagementError?error.status:400);}
  });
  // Legacy toggle is retained; the explicit reaction endpoint is idempotent.
  app.post('/api/comments/:id/like',writeLimit,requireAuth,(req,res)=>{
    try{res.json(commentService.toggleLike(routeParam(req,'id'),(req as AuthenticatedRequest).user));}
    catch(error){fail(res,error,error instanceof EngagementError?error.status:400);}
  });
}
