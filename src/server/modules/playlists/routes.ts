import type {Express,Request,Response} from 'express';
import type {RouteDependencies} from '../../http/route-dependencies.ts';
import {routeParam,fail} from '../../http/helpers.ts';
import {EngagementError} from '../engagement/types.ts';
import {playlistCreateSchema,playlistPatchSchema} from './validation.ts';
import type {PlaylistViewer} from './types.ts';
type AuthenticatedRequest=Request&{user:PlaylistViewer};
export function registerPlaylistsRoutes(app:Express,{playlistService,requireAuth,optionalUser,writeLimit}:Pick<RouteDependencies,'playlistService'|'requireAuth'|'optionalUser'|'writeLimit'>){
  const guard=(res:Response,work:()=>unknown,status=200)=>{
    res.set('Cache-Control','private, no-store');
    try{res.status(status).json(work());}
    catch(error){fail(res,error,error instanceof EngagementError?error.status:400);}
  };
  app.get('/api/me/playlists',requireAuth,(req,res)=>guard(res,()=>playlistService.list((req as AuthenticatedRequest).user,typeof req.query.videoId==='string'?req.query.videoId:'')));
  app.post('/api/me/playlists',writeLimit,requireAuth,(req,res)=>guard(res,()=>playlistService.create((req as AuthenticatedRequest).user,playlistCreateSchema.parse(req.body)),201));
  app.patch('/api/me/playlists/:id',writeLimit,requireAuth,(req,res)=>guard(res,()=>playlistService.update(routeParam(req,'id'),(req as AuthenticatedRequest).user,playlistPatchSchema.parse(req.body))));
  app.delete('/api/me/playlists/:id',writeLimit,requireAuth,(req,res)=>guard(res,()=>playlistService.remove(routeParam(req,'id'),(req as AuthenticatedRequest).user)));
  app.get('/api/playlists/:id',async(req,res)=>{
    const viewer=await optionalUser(req);
    guard(res,()=>playlistService.detail(routeParam(req,'id'),viewer??null));
  });
  app.post('/api/playlists/:id/videos/:videoId',writeLimit,requireAuth,(req,res)=>guard(res,()=>playlistService.toggleItem(routeParam(req,'id'),routeParam(req,'videoId'),(req as AuthenticatedRequest).user)));
  app.get('/api/creator/:username',async(req,res)=>{
    const viewer=await optionalUser(req);
    guard(res,()=>playlistService.creator(routeParam(req,'username'),viewer??null));
  });
}
