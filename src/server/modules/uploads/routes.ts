import express, { type Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { routeParam, fail } from '../../http/helpers.ts';
import { z } from 'zod';
import {QueueError} from '../processing/repository.ts';
import { createStudioHelpers } from '../studio/shared.ts';
import type { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { ChunkUploadError } from '../../upload-chunks.ts';
import { MAX_VIDEO_UPLOAD_BYTES, UPLOAD_CHUNK_BYTES, safeUploadExtension } from './config.ts';

import {createDirectUploadRepository,type IngestActor} from './direct-repository.ts';
import {createDirectUploadService} from './direct-service.ts';
import {createFinalizationRepository} from './finalization-repository.ts';
import {createFinalizationService} from './finalization-service.ts';
import {createUploadSessionRepository} from './session-repository.ts';
import {createUploadSessionService} from './session-service.ts';
import {UploadSessionError} from './session-types.ts';
import {uploadCreateSchema,uploadMetadataSchema} from './session-validation.ts';

export function registerUploadsRoutes(app:Express,deps:Pick<RouteDependencies,'db'|'requireAuth'|'writeLimit'|'uploadLimit'|'uploadChunkLimit'|'storage'|'now'|'uid'|'notify'|'setVideoTags'>) {
const {db,requireAuth,writeLimit,uploadLimit,uploadChunkLimit,storage,now,uid,notify,setVideoTags}=deps;
const uploadsDir=storage.directory('uploads');
const {assertCategory,queueQuota}=createStudioHelpers({db});
const videoUploadStorage = multer.diskStorage({
  destination: uploadsDir,
  filename: (_req, file, callback) => callback(null, `${Date.now()}-${uid()}${safeUploadExtension(file)}`)
});
const upload = multer({
  storage: videoUploadStorage,
  limits: { fileSize: MAX_VIDEO_UPLOAD_BYTES, files: 2, fields: 20 },
  fileFilter: (_req, file, callback) => {
    const videoMimes = ['video/mp4', 'video/webm', 'application/x-mpegURL', 'application/vnd.apple.mpegurl', 'application/octet-stream'];
    const imageMimes = ['image/jpeg', 'image/png', 'image/webp'];
    const ok = file.fieldname === 'video' ? videoMimes.includes(file.mimetype) : imageMimes.includes(file.mimetype);

    if (!ok) {
      callback(new Error('Недопустимый тип файла'));
      return;
    }

    callback(null, true);
  }
});

const uploadThumbnail = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1, fields: 5 },
  fileFilter: (_req, file, callback) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      callback(new Error('Обложка должна быть JPEG, PNG или WebP'));
      return;
    }
    callback(null, true);
  }
});

const sessionRepository=createUploadSessionRepository(db);
const sessions=createUploadSessionService({sessions:sessionRepository,storage,now,uid,assertCategory});
const finalization=createFinalizationService({sessions:sessionRepository,journal:createFinalizationRepository({db,now,uid,notify,setVideoTags}),storage,now,uid});
function uploadSessionOwner(req:Request,res:Response,next:NextFunction){
  if(!sessions.owns(routeParam(req,'id'),(req as any).user.id))return res.status(404).json({error:'Сессия загрузки не найдена'});
  next();
}
function sessionFailure(res:Response,error:unknown){
  if(error instanceof UploadSessionError)return fail(res,error,error.status);
  if(error instanceof z.ZodError)return fail(res,error);
  console.error('[upload] Ошибка сессии:',error);
  return res.status(500).json({error:'Ошибка сохранения сессии загрузки'});
}
app.post('/api/studio/upload-sessions',uploadLimit,writeLimit,requireAuth,async(req,res)=>{
  try{res.status(201).json(await sessions.create((req as any).user.id,uploadCreateSchema.parse(req.body)));}
  catch(error){sessionFailure(res,error);}
});
app.get('/api/studio/upload-sessions/:id',requireAuth,uploadSessionOwner,async(req,res)=>{
  try{res.set('Cache-Control','private, no-store').json(await sessions.get(routeParam(req,'id'),(req as any).user.id));}
  catch(error){sessionFailure(res,error);}
});
app.patch('/api/studio/upload-sessions/:id',writeLimit,requireAuth,uploadSessionOwner,async(req,res)=>{
  try{res.json(await sessions.update(routeParam(req,'id'),(req as any).user.id,uploadMetadataSchema.parse(req.body)));}
  catch(error){sessionFailure(res,error);}
});
app.post('/api/studio/upload-sessions/:id/thumbnail',writeLimit,requireAuth,uploadSessionOwner,uploadThumbnail.single('thumbnail'),async(req,res)=>{
  try{res.json(await sessions.thumbnail(routeParam(req,'id'),(req as any).user.id,req.file));}
  catch(error){sessionFailure(res,error);}
});
app.put('/api/studio/upload-sessions/:id/chunk',uploadChunkLimit,requireAuth,uploadSessionOwner,express.raw({type:'application/octet-stream',limit:UPLOAD_CHUNK_BYTES+1024}),async(req,res)=>{
  try{
    res.json(await sessions.chunk(routeParam(req,'id'),(req as any).user.id,Number(req.get('x-upload-offset')),Buffer.isBuffer(req.body)?req.body:Buffer.alloc(0)));
  }catch(error){
    if(error instanceof ChunkUploadError)return res.status(error.status).json({error:error.message,...(error.expectedOffset===undefined?{}:{expectedOffset:error.expectedOffset})});
    console.error('[upload] Ошибка записи чанка:',error);
    return res.status(500).json({error:'Ошибка сохранения блока. Повтори загрузку — прогресс восстановится с диска.'});
  }
});
app.delete('/api/studio/upload-sessions/:id',writeLimit,requireAuth,uploadSessionOwner,async(req,res)=>{
  try{res.json(await sessions.cancel(routeParam(req,'id'),(req as any).user.id));}
  catch(error){sessionFailure(res,error);}
});

app.post('/api/studio/upload-sessions/:id/complete',uploadLimit,writeLimit,requireAuth,uploadSessionOwner,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  try{
    const result=await finalization.complete(routeParam(req,'id'),(req as any).user.id);
    res.status(result.statusCode).json(result.body);
  }catch(error){sessionFailure(res,error);}
});

const directUpload=createDirectUploadService({repository:createDirectUploadRepository({db,uid,notify,setVideoTags}),storage,now,uid,assertCategory});
app.post('/api/studio/videos',uploadLimit,writeLimit,requireAuth,queueQuota,upload.fields([{name:'video',maxCount:1},{name:'thumbnail',maxCount:1}]),async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  const files=req.files as Record<string,Express.Multer.File[]>|undefined;
  try{
    const result=await directUpload.ingest((req as Request&{user:IngestActor}).user,req.body,files?.video?.[0],files?.thumbnail?.[0]);
    res.status(201).json(result);
  }catch(error){fail(res,error,error instanceof QueueError||error instanceof UploadSessionError?error.status:400);}
});
return {startCleanup(){
  // Recover before stale cleanup, never enqueue jobs automatically on startup.
  const run=()=>void finalization.recover().then(()=>sessions.cleanup()).catch(error=>console.error('[upload] Ошибка восстановления или очистки:',error));
  run();
  const timer=setInterval(run,60*60*1000);timer.unref();
  return ()=>clearInterval(timer);
}};
}
