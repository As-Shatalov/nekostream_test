import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { request } from 'node:http';
import express from 'express';
import { ensureRegionSchema, updateRegionPolicy } from '../src/server/region-store.ts';
import { readServiceConfig, regionalServiceStatus, createRegionalServiceGuard, REGIONAL_SERVICE_MOUNTS } from '../src/server/region-service.ts';

function fixture() {
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE videos(id TEXT PRIMARY KEY)');
  ensureRegionSchema(db);
  return db;
}

test('service enforcement is opt-in and configuration is validated',()=>{
  const db=fixture();
  try {
    assert.equal(readServiceConfig('EU').enabled,false);
    assert.throws(()=>readServiceConfig('EU','yes'));
    updateRegionPolicy(db,'GLOBAL',{serviceMode:'disabled'},'admin');
    assert.deepEqual(regionalServiceStatus(db,readServiceConfig('EU')),{
      enforcementActive:false,region:'EU',configuredMode:'disabled',effectiveMode:'active'
    });
    assert.equal(regionalServiceStatus(db,readServiceConfig('EU','true')).effectiveMode,'disabled');
  } finally {db.close();}
});

test('effective service mode uses strongest GLOBAL and instance rule',()=>{
  const db=fixture();
  try {
    const status=(region:'EU'|'RU'|'GLOBAL')=>regionalServiceStatus(db,readServiceConfig(region,'true')).effectiveMode;
    updateRegionPolicy(db,'EU',{serviceMode:'read_only'},'admin');
    assert.equal(status('EU'),'read_only');assert.equal(status('RU'),'active');
    updateRegionPolicy(db,'GLOBAL',{serviceMode:'disabled'},'admin');
    assert.equal(status('EU'),'disabled');assert.equal(status('RU'),'disabled');
    updateRegionPolicy(db,'GLOBAL',{serviceMode:'active'},'admin');
    assert.equal(status('EU'),'read_only');assert.equal(status('GLOBAL'),'active');
  } finally {db.close();}
});

test('HTTP service guard controls all API/media mounts, writes and recovery without trusting headers',async()=>{
  const db=fixture();
  const app=express();
  let viewer:{role:string;banned_at?:string;suspended_until?:string}|null=null;
  let handled=0;
  app.use([...REGIONAL_SERVICE_MOUNTS],createRegionalServiceGuard(db,readServiceConfig('EU','true'),async()=>viewer));
  // These fixture handlers represent admission to downstream routes.
  // Real admin endpoints retain their own requireRole middleware.
  app.get('/api/region/status',(_req,res)=>res.json(regionalServiceStatus(db,readServiceConfig('EU','true'))));
  app.patch('/api/admin/regions/:code',(_req,res)=>{
    if(viewer?.role!=='admin'||viewer.banned_at||viewer.suspended_until) return res.sendStatus(403);
    updateRegionPolicy(db,'GLOBAL',{serviceMode:'active'},'admin');
    res.sendStatus(200);
  });
  app.use((_req,res)=>{handled++;res.sendStatus(200);});
  const server=app.listen(0,'127.0.0.1');
  try {
    await new Promise<void>((ok,fail)=>{server.once('listening',ok);server.once('error',fail);});
    const addr=server.address();assert.ok(addr&&typeof addr!=='string');
    const call=(path:string,method='GET',headers:Record<string,string>={})=>new Promise<{status:number;body:string;cache:string|undefined}>((ok,fail)=>{
      const req=request({hostname:'127.0.0.1',port:addr.port,path,method,headers:{Connection:'close',...headers}},res=>{
        let body='';res.setEncoding('utf8');res.on('data',c=>{body+=c;});res.on('end',()=>ok({status:res.statusCode!,body,cache:res.headers['cache-control']}));
      });req.on('error',fail);req.end();
    });
    const media=['/uploads/video.mp4','/media/video/master.m3u8','/media/video/720p/seg.ts','/profile-media/avatar.webp','/bug-media/screenshot.png'];
    assert.equal((await call('/api/videos','POST')).status,200);
    updateRegionPolicy(db,'EU',{serviceMode:'read_only'},'admin');
    assert.equal((await call('/api/videos')).status,200);
    for(const path of media) assert.equal((await call(path,'GET',{Range:'bytes=0-1'})).status,200);
    const before=handled;
    for(const [path,method] of [['/api/auth/register','POST'],['/api/studio/upload-sessions','POST'],['/api/studio/upload-sessions/id/chunk','PUT'],['/api/studio/upload-sessions/id/complete','POST'],['/api/me/profile','PATCH'],['/api/me/playlists/id','DELETE'],['/API/videos/id/view','POST']]){
      const r=await call(path,method);assert.equal(r.status,503,path);assert.equal(JSON.parse(r.body).code,'REGION_READ_ONLY');
    }
    assert.equal(handled,before);
    assert.equal((await call('/api/auth/login','POST')).status,200);
    updateRegionPolicy(db,'GLOBAL',{serviceMode:'disabled'},'admin');
    for(const path of ['/api/videos','/API/videos',...media]){
      const r=await call(path);assert.equal(r.status,503,path);assert.equal(JSON.parse(r.body).code,'REGION_DISABLED');
      assert.equal(r.cache,'private, no-store');assert.equal((await call(path,'HEAD')).status,503);
    }
    assert.equal((await call('/api/videos','GET',{'X-Region':'RU','X-Role':'admin'})).status,503);
    for(const path of ['/api/health','/api/region/status','/api/auth/me']) assert.equal((await call(path)).status,200);
    assert.equal((await call('/api/auth/logout','POST')).status,200);
    assert.equal((await call('/api/auth/login','POST')).status,200);
    assert.equal((await call('/api/auth/register','POST')).status,503);
    assert.equal((await call('/admin?tab=regions')).status,200,'SPA shell remains reachable');
    assert.equal((await call('/api/admin/regions','GET')).status,503);
    for(const invalid of [{role:'user'},{role:'moderator'},{role:'admin',banned_at:'2026-01-01'},{role:'admin',suspended_until:'2999-01-01'}]){
      viewer=invalid;
      assert.equal((await call('/api/admin/regions/GLOBAL','PATCH')).status,503);
    }
    viewer={role:'admin'};
    assert.equal((await call('/api/admin/regions')).status,200);
    assert.equal((await call('/api/videos')).status,503,'admin cannot bypass public service');
    assert.equal((await call('/api/admin/regions/GLOBAL','PATCH')).status,200);
    assert.equal((await call('/api/videos')).status,200);
    assert.equal((await call('/api/videos','POST')).status,503,'local read-only still inherited');
    updateRegionPolicy(db,'EU',{serviceMode:'active'},'admin');
    assert.equal((await call('/api/videos','POST')).status,200);
  } finally {await new Promise<void>(ok=>server.close(()=>ok()));db.close();}
});
