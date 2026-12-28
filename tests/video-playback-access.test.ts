import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import express from 'express';
import { ensureRegionSchema, updateVideoRegionRule, updateRegionPolicy } from '../src/server/region-store.ts';
import { readPlaybackConfig, canPlayVideo, canonicalMediaPath, createVideoMediaGuard } from '../src/server/video-playback-access.ts';

const config=readPlaybackConfig({enabled:true,region:'EU'},'true');
function fixture() {
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY);
    CREATE TABLE videos(id TEXT PRIMARY KEY, creator_id TEXT, status TEXT, visibility TEXT, original_video_url TEXT, thumbnail_url TEXT);
    INSERT INTO videos VALUES
      ('open','alice','published','public','/uploads/open.mp4','/uploads/open.jpg'),
      ('secret','alice','published','private','/uploads/secret.mp4',''),
      ('shared','alice','published','public','/uploads/open.mp4',''),
      ('hidden','bob','published','unlisted','/uploads/hidden.mp4','');`);
  ensureRegionSchema(db);
  return db;
}

test('playback is opt-in and requires discovery to be active',()=>{
  assert.equal(readPlaybackConfig({enabled:false,region:'EU'}).playbackEnabled,false);
  assert.throws(()=>readPlaybackConfig({enabled:false,region:'EU'},'true'));
  assert.throws(()=>readPlaybackConfig({enabled:true,region:'EU'},'yes'));
});

test('playback preserves private-video permissions and global restrictions; hidden permits direct playback',()=>{
  const db=fixture();
  try {
    const video=(id:string)=>db.prepare('SELECT * FROM videos WHERE id=?').get(id) as any;
    const owner={id:'alice'},admin={id:'staff',role:'admin'};
    assert.equal(canPlayVideo(db,config,video('secret'),null),false);
    assert.equal(canPlayVideo(db,config,video('secret'),owner),true);
    updateVideoRegionRule(db,'secret','GLOBAL','blocked','','admin');
    assert.equal(canPlayVideo(db,config,video('secret'),owner),false);
    assert.equal(canPlayVideo(db,config,video('secret'),admin),false);
    assert.equal(canPlayVideo(db,{...config,playbackEnabled:false},video('secret'),owner),true);
    updateVideoRegionRule(db,'hidden','EU','hidden','','admin');
    assert.equal(canPlayVideo(db,config,video('hidden'),null),true);
    updateVideoRegionRule(db,'hidden','RU','blocked','','admin');
    assert.equal(canPlayVideo(db,config,video('hidden'),null),true);
    assert.equal(canPlayVideo(db,{...config,region:'RU'},video('hidden'),null),false);
    updateRegionPolicy(db,'EU',{serviceMode:'disabled'},'admin');
    // Service shutdown is deliberately not implemented by this patch.
    assert.equal(canPlayVideo(db,config,video('open'),null),true);
  } finally {db.close();}
});

test('canonical media paths reject traversal, aliases and ambiguous separators',()=>{
  assert.deepEqual(canonicalMediaPath('/open/720p/index.m3u8','media'),['open','720p','index.m3u8']);
  assert.deepEqual(canonicalMediaPath('/open.mp4','uploads'),['open.mp4']);
  for(const path of ['/open/../secret/master.m3u8','/open/%2e%2e/secret/master.m3u8','/open/%2fsecret','/open\\secret/segment.ts','/open//segment.ts','/open/segment.ts:alt','/open/segment.ts.','/open/.secret','/open/']) {
    assert.equal(canonicalMediaPath(path,'media'),null,path);
  }
  assert.equal(canonicalMediaPath('/nested/open.mp4','uploads'),null);
});

test('HTTP media guard checks manifests, segments, thumbnails, raw uploads, HEAD and Range on every request',async()=>{
  const db=fixture();
  const root=mkdtempSync(join(tmpdir(),'neko-playback-'));
  const media=join(root,'media'),uploads=join(root,'uploads');
  mkdirSync(uploads,{recursive:true});
  for(const name of ['open.mp4','open.jpg','secret.mp4','hidden.mp4'])writeFileSync(join(uploads,name),'0123456789');
  for(const id of ['open','secret','hidden']){
    mkdirSync(join(media,id,'720p'),{recursive:true});
    for(const name of ['master.m3u8','thumbnail.jpg','720p/index.m3u8','720p/segment_001.ts'])writeFileSync(join(media,id,name),'0123456789');
  }
  const app=express();
  // Fixture viewer is not sourced from a client header, just injected by the test.
  let viewer:{id:string;role?:string}|null=null;
  for(const [kind,dir] of [['media',media],['uploads',uploads]] as const) {
    app.use('/'+kind,createVideoMediaGuard(db,config,kind,async()=>viewer),
      express.static(dir,{cacheControl:false,index:false,redirect:false,fallthrough:false,dotfiles:'deny'}));
  }
  const server=app.listen(0,'127.0.0.1');
  try {
    await new Promise<void>((ok,fail)=>{server.once('listening',ok);server.once('error',fail);});
    const address=server.address();
    assert.ok(address&&typeof address!=='string');
    const port=address.port;
    const get=(path:string,method='GET',headers:Record<string,string>={})=>new Promise<{status:number;cache:string|undefined;body:string}>((ok,fail)=>{
      const req=request({hostname:'127.0.0.1',port,path,method,headers:{Connection:'close',...headers}},res=>{
        let body='';res.setEncoding('utf8');res.on('data',chunk=>{body+=chunk;});res.on('end',()=>ok({status:res.statusCode!,cache:res.headers['cache-control'],body}));
      });
      req.on('error',fail);req.end();
    });
    const paths=['/media/open/master.m3u8','/media/open/720p/index.m3u8','/media/open/720p/segment_001.ts','/media/open/thumbnail.jpg','/uploads/open.mp4','/uploads/open.jpg'];
    for(const p of paths){
      const r=await get(p);
      assert.equal(r.status,200,p);assert.equal(r.cache,'private, no-store');assert.equal(r.body,'0123456789');
    }
    assert.equal((await get('/uploads/open.mp4','GET',{Range:'bytes=0-2'})).status,206);
    assert.equal((await get('/uploads/secret.mp4')).status,404);
    viewer={id:'alice'};
    assert.equal((await get('/uploads/secret.mp4')).status,200);
    viewer=null;
    updateVideoRegionRule(db,'hidden','EU','hidden','','admin');
    assert.equal((await get('/media/hidden/master.m3u8')).status,200);
    updateVideoRegionRule(db,'open','EU','blocked','','admin');
    for(const p of paths){
      assert.equal((await get(p)).status,404,p);
      assert.equal((await get(p,'HEAD')).status,404,p);
    }
    assert.equal((await get('/uploads/open.mp4','GET',{Range:'bytes=0-2','X-Region':'RU'})).status,404);
    assert.equal((await get('/media/hidden/%2e%2e/open/master.m3u8')).status,404);
    assert.equal((await get('/media/hidden/../open/master.m3u8')).status,404);
    viewer={id:'staff',role:'admin'};
    assert.equal((await get('/media/open/master.m3u8')).status,404);
    updateVideoRegionRule(db,'open','EU','inherit','','admin');
    updateVideoRegionRule(db,'shared','GLOBAL','blocked','','admin');
    assert.equal((await get('/uploads/open.mp4')).status,404,'shared file must not bypass restriction');
    assert.equal((await get('/media/open/master.m3u8')).status,200);
  } finally {
    await new Promise<void>(ok=>server.close(()=>ok()));
    db.close();rmSync(root,{recursive:true,force:true});
  }
});
