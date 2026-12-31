import type {Express,Request} from 'express';
import type {RouteDependencies} from '../../http/route-dependencies.ts';
import type {LibraryViewer} from './types.ts';
type AuthenticatedRequest=Request&{user:LibraryViewer};
export function registerLibraryRoutes(app:Express,{requireAuth,libraryService}:Pick<RouteDependencies,'requireAuth'|'libraryService'>){
  for(const [path,kind] of [['favorites','favorites'],['watch-later','watch_later'],['history','history']] as const){
    app.get('/api/me/'+path,requireAuth,(req,res)=>{
      res.set('Cache-Control','private, no-store');
      res.json(libraryService.videos(kind,(req as AuthenticatedRequest).user));
    });
  }
  app.get('/api/me/following',requireAuth,(req,res)=>{
    res.set('Cache-Control','private, no-store');
    res.json(libraryService.following((req as AuthenticatedRequest).user));
  });
  app.get('/api/me/summary',requireAuth,(req,res)=>{
    res.set('Cache-Control','private, no-store');
    res.json(libraryService.summary((req as AuthenticatedRequest).user));
  });
}
