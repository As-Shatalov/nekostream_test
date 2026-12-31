import type { Express, Request } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { routeParam, fail } from '../../http/helpers.ts';
import multer from 'multer';
import { profileSchema, PROFILE_IMAGE_BYTES, PROFILE_IMAGE_TYPES } from './validation.ts';

type AuthenticatedRequest = Request & {user:{id:string}};

export function registerProfileRoutes(app:Express,deps:Pick<RouteDependencies,'profileService'|'requireAuth'|'uploadLimit'|'writeLimit'>) {
  const {profileService,requireAuth,uploadLimit,writeLimit}=deps;
  const profileMediaUpload=multer({
    storage:multer.memoryStorage(),
    limits:{fileSize:PROFILE_IMAGE_BYTES,files:1,fields:4},
    fileFilter:(_req,file,callback)=>{
      if(!PROFILE_IMAGE_TYPES.some(type=>type===file.mimetype)){
        callback(new Error('Изображение профиля должно быть JPEG, PNG или WebP'));
        return;
      }
      callback(null,true);
    }
  });
  app.post('/api/me/profile-media/:kind',uploadLimit,requireAuth,profileMediaUpload.single('image'),async(req,res)=>{
    try{
      const url=await profileService.uploadImage((req as AuthenticatedRequest).user.id,routeParam(req,'kind'),req.file);
      res.status(201).json({url});
    }catch(error){fail(res,error);}
  });
  app.patch('/api/me/profile',writeLimit,requireAuth,async(req,res)=>{
    try{
      const user=await profileService.update((req as AuthenticatedRequest).user.id,profileSchema.parse(req.body));
      res.json({user});
    }catch(error){fail(res,error);}
  });
}
