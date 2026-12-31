import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express, { type RequestHandler } from 'express';
import { createViewRepository } from '../src/server/modules/views/repository.ts';
import { createViewService } from '../src/server/modules/views/service.ts';
import { registerViewsRoutes } from '../src/server/modules/views/routes.ts';
import { createCommentRepository } from '../src/server/modules/comments/repository.ts';
import { createCommentService } from '../src/server/modules/comments/service.ts';
import { registerCommentsRoutes } from '../src/server/modules/comments/routes.ts';
import { registerRegionalAdminRoutes } from '../src/server/modules/regional-admin/routes.ts';
import { thresholdForVideo } from '../src/server/modules/views/metrics.ts';
import { ensureRegionSchema } from '../src/server/region-store.ts';
import { ensureNodeRegistrySchema } from '../src/server/region-node-registry.ts';

const pass:RequestHandler=(_req,_res,next)=>next();
const now=()=>new Date().toISOString();
const actor={id:'viewer',role:'user',display_name:'Viewer',username:'viewer',avatar_url:''};
const requireAuth:RequestHandler=(req,res,next)=>{
  if(req.get('Authorization')!=='fixture')return res.sendStatus(401);
  (req as any).user=actor;next();
};
const optionalUser=async()=>actor;
const uid=randomUUID;

async function withHttp(app:ReturnType<typeof express>,fn:(call:(path:string,method?:string,body?:unknown,auth?:string)=>Promise<{status:number;data:any}>)=>Promise<void>){
  const server=app.listen(0,'127.0.0.1');
  try{
    await once(server,'listening');
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const call=async(path:string,method='GET',body?:unknown,auth='fixture')=>{
      const response=await fetch('http://127.0.0.1:'+address.port+path,{method,headers:{'Content-Type':'application/json',Authorization:auth,Connection:'close'},...(body===undefined?{}:{body:JSON.stringify(body)})});
      const raw=await response.text();
      let data:any=raw;try{data=JSON.parse(raw);}catch{}
      return {status:response.status,data};
    };
    await fn(call);
  }finally{await new Promise<void>(ok=>server.close(()=>ok()));}
}

test('extracted view route preserves threshold, history and viewer deduplication',async()=>{
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE videos(id TEXT PRIMARY KEY,creator_id TEXT,duration_seconds INTEGER,views INTEGER,status TEXT,visibility TEXT);
    INSERT INTO videos VALUES ('v','owner',4,0,'published','public');
    CREATE TABLE video_views(id TEXT PRIMARY KEY,video_id TEXT,user_id TEXT,session_id TEXT,viewer_key TEXT,watch_seconds INTEGER,current_position REAL,completion REAL,counted INTEGER,counted_at TEXT,last_seen_at TEXT,created_at TEXT);
    CREATE TABLE history(user_id TEXT,video_id TEXT,progress_seconds INTEGER,last_watched_at TEXT,PRIMARY KEY(user_id,video_id));`);
  const app=express();app.use(express.json());
  registerViewsRoutes(app,{viewService:createViewService({views:createViewRepository(db,{enabled:false,region:'GLOBAL',playbackEnabled:false}),uid}),optionalUser,writeLimit:pass});
  try{
    await withHttp(app,async call=>{
      const threshold=Math.ceil(thresholdForVideo(4));
      const send=(sessionId:string,watchSeconds:number)=>call('/api/videos/v/view','POST',{sessionId,watchSeconds,currentTime:watchSeconds,completion:Math.min(1,watchSeconds/4)});
      const early=await send('session-one',threshold-1);
      assert.equal(early.status,200);assert.equal(early.data.countedView,false);
      const counted=await send('session-one',threshold);
      assert.equal(counted.data.countedView,true);assert.equal(counted.data.publicViews,1);
      assert.equal((await send('session-one',threshold+1)).data.countedView,false);
      assert.equal((await send('session-two',threshold+1)).data.countedView,false);
      assert.equal(db.prepare('SELECT views FROM videos WHERE id=?').get('v')?.views,1);
      assert.equal(db.prepare('SELECT progress_seconds FROM history WHERE user_id=?').get(actor.id)?.progress_seconds,threshold+1);
      assert.equal((await call('/api/videos/unknown/view','POST',{sessionId:'session-one',watchSeconds:1,completion:0})).status,404);
    });
  }finally{db.close();}
});

test('extracted comments route preserves replies, notifications, counters and legacy reactions',async()=>{
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT,display_name TEXT,avatar_url TEXT,comment_name_mode TEXT,role TEXT);
    INSERT INTO users VALUES ('viewer','viewer','Viewer','','username','user'),('owner','owner','Owner','','display_name','user');
    CREATE TABLE videos(id TEXT PRIMARY KEY,creator_id TEXT,title TEXT,comments_count INTEGER,status TEXT,visibility TEXT);
    INSERT INTO videos VALUES ('v','owner','Test',1,'published','public');
    CREATE TABLE comments(id TEXT PRIMARY KEY,video_id TEXT,user_id TEXT,parent_id TEXT,body TEXT,created_at TEXT,hidden INTEGER DEFAULT 0,pinned INTEGER DEFAULT 0,likes INTEGER DEFAULT 0,dislikes INTEGER DEFAULT 0);
    INSERT INTO comments(id,video_id,user_id,body,created_at) VALUES ('parent','v','owner','Original','2026-01-01');
    CREATE TABLE comment_likes(user_id TEXT,comment_id TEXT,created_at TEXT,PRIMARY KEY(user_id,comment_id));
    CREATE TABLE comment_dislikes(user_id TEXT,comment_id TEXT,created_at TEXT,PRIMARY KEY(user_id,comment_id));`);
  const notifications:any[]=[];
  const app=express();app.use(express.json());
  registerCommentsRoutes(app,{commentService:createCommentService({comments:createCommentRepository(db,{enabled:false,region:'GLOBAL',playbackEnabled:false}),now,uid,notify:(...args:any[])=>{notifications.push(args);}}),optionalUser,requireAuth:requireAuth as any,writeLimit:pass});
  try{
    await withHttp(app,async call=>{
      assert.equal((await call('/api/videos/v/comments','POST',{body:'No auth'},'')).status,401);
      const reply=await call('/api/videos/v/comments','POST',{body:'Reply',parentId:'parent'});
      assert.equal(reply.status,201);assert.equal(reply.data.comment.parent_id,'parent');assert.equal(reply.data.comment.author_label,'@viewer');
      assert.equal(notifications.length,1);assert.equal(notifications[0][0],'owner');assert.equal(notifications[0][1],'comment_reply');
      assert.equal(db.prepare('SELECT comments_count FROM videos').get()?.comments_count,2);
      const invalid=await call('/api/videos/v/comments','POST',{body:'Reply',parentId:'absent'});
      assert.equal(invalid.status,400);
      assert.equal((await call('/api/comments/parent/reaction','POST',{reaction:'dislike'})).data.dislikes,1);
      const legacy=await call('/api/comments/parent/like','POST');
      assert.equal(legacy.data.likes,1);assert.equal(legacy.data.dislikes,0);
      const list=await call('/api/videos/v/comments');
      assert.equal(list.status,200);assert.equal(list.data.comments.find((c:any)=>c.id==='parent').viewer_reaction,'like');
    });
  }finally{db.close();}
});

test('extracted regional administration retains admin role checks and transactional node audit',async()=>{
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE videos(id TEXT PRIMARY KEY,title TEXT); CREATE TABLE fixture_audit(action TEXT,target TEXT);');
  ensureRegionSchema(db);ensureNodeRegistrySchema(db);
  const app=express();app.use(express.json());
  const requireRole=(...roles:string[]):RequestHandler[]=>[(req,res,next)=>{
    if(req.get('Authorization')!=='admin'||!roles.includes('admin'))return res.sendStatus(403);
    (req as any).user={id:'admin',role:'admin'};next();
  }];
  let failAudit=false;
  registerRegionalAdminRoutes(app,{db,requireRole:requireRole as any,discoveryConfig:{enabled:false,region:'EU'},playbackConfig:{enabled:false,region:'EU',playbackEnabled:false},serviceConfig:{enabled:false,region:'EU'},phoneRegionService:{enabled:false} as any,localNodeId:'eu-api-01',audit:(_actor,action,_type,target)=>{
    if(failAudit)throw new Error('audit failed');
    db.prepare('INSERT INTO fixture_audit VALUES (?,?)').run(action,target);
  }});
  try{
    await withHttp(app,async call=>{
      assert.equal((await call('/api/admin/regions')).status,403);
      assert.equal((await call('/api/admin/regions','GET',undefined,'admin')).status,200);
      const node={id:'eu-api-01',region:'EU',role:'api',label:'EU',endpoint:'',state:'planned'};
      assert.equal((await call('/api/admin/regional-nodes','POST',node)).status,403);
      failAudit=true;
      assert.equal((await call('/api/admin/regional-nodes','POST',node,'admin')).status,400);
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM regional_nodes').get()?.c,0);
      failAudit=false;
      assert.equal((await call('/api/admin/regional-nodes','POST',node,'admin')).status,201);
      assert.equal((await call('/api/admin/regional-nodes','POST',node,'admin')).status,409);
      const list=await call('/api/admin/regional-nodes','GET',undefined,'admin');
      assert.equal(list.data.nodes[0].observation,'current_instance');
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM fixture_audit').get()?.c,1);
    });
  }finally{db.close();}
});
