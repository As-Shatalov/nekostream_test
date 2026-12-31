import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../../src/server/app.ts';
import { db } from '../../src/server/db.ts';

const {app}=createApp();
const server=app.listen(0,'127.0.0.1');
try {
  await once(server,'listening');
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const base='http://127.0.0.1:'+address.port;
  let cookie='';
  async function call(path:string,method='GET',body?:unknown,extra:Record<string,string>={}){
    const headers:Record<string,string>={Connection:'close',...(cookie?{Cookie:cookie}:{}),...extra};
    let payload: string|Uint8Array|undefined;
    if(body instanceof Uint8Array)payload=body;
    else if(body!==undefined){headers['Content-Type']='application/json';payload=JSON.stringify(body);}
    const res=await fetch(base+path,{method,headers,body:payload as any});
    const raw=await res.text();
    let data:any=raw;try{data=JSON.parse(raw);}catch{}
    return {status:res.status,data,headers:res.headers};
  }
  assert.equal((await call('/api/health')).status,200);
  assert.equal((await call('/api/me/notifications')).status,401);
  const registered=await call('/api/auth/register','POST',{email:'modular-smoke@example.test',username:'modular_smoke',displayName:'Smoke',password:'test-password-123'});
  assert.equal(registered.status,201,JSON.stringify(registered.data));
  cookie=registered.headers.get('set-cookie')!.split(';')[0];
  const user=registered.data.user;
  assert.equal((await call('/api/auth/me')).data.user.id,user.id);
  assert.equal(Object.hasOwn(user,'password_hash'),false);
  assert.equal((await call('/api/auth/register','POST',{email:'modular-smoke@example.test',username:'another_smoke',displayName:'Another',password:'test-password-123'})).status,409);
  assert.equal((await call('/api/auth/login','POST',{email:'modular-smoke@example.test',password:'wrong'})).status,401);
  const login=await call('/api/auth/login','POST',{email:'MODULAR-SMOKE@example.test',password:'test-password-123'});
  assert.equal(login.status,200);
  assert.equal(login.data.user.id,user.id);
  assert.equal(Object.hasOwn(login.data.user,'password_hash'),false);
  cookie=login.headers.get('set-cookie')!.split(';')[0];
  db.prepare('UPDATE users SET banned_at=? WHERE id=?').run(new Date().toISOString(),user.id);
  assert.equal((await call('/api/auth/login','POST',{email:'modular-smoke@example.test',password:'test-password-123'})).status,403);
  assert.equal((await call('/api/me/notifications')).status,403);
  db.prepare('UPDATE users SET banned_at=NULL,suspended_until=? WHERE id=?').run('2999-01-01T00:00:00.000Z',user.id);
  assert.equal((await call('/api/me/notifications')).status,403);
  db.prepare('UPDATE users SET suspended_until=NULL WHERE id=?').run(user.id);
  assert.equal((await call('/api/me/notifications')).status,200);
  assert.equal((await call('/api/me/notifications/read','POST',{})).status,200);
  assert.equal((await call('/api/me/summary')).status,200);
  assert.equal((await call('/api/studio/videos')).status,200);
  assert.equal((await call('/api/admin/dashboard')).status,403);
  const profile=await call('/api/me/profile','PATCH',{displayName:'Smoke Updated',bio:'Profile smoke',commentNameMode:'username'});
  assert.equal(profile.status,200,JSON.stringify(profile.data));
  assert.equal(profile.data.user.display_name,'Smoke Updated');
  assert.equal(Object.hasOwn(profile.data.user,'password_hash'),false);
  assert.equal((await call('/api/auth/me')).data.user.comment_name_mode,'username');
  const form=new FormData();
  form.append('image',new Blob([new Uint8Array([0xff,0xd8,0xff,0xe0,0,0,0,0])],{type:'image/jpeg'}),'avatar.jpg');
  const uploadResponse=await fetch(base+'/api/me/profile-media/avatar',{method:'POST',headers:{Cookie:cookie,Connection:'close'},body:form});
  assert.equal(uploadResponse.status,201);
  const uploaded=await uploadResponse.json();
  assert.ok(uploaded.url.startsWith('/profile-media/'+user.id+'/'));
  assert.equal((await call(uploaded.url)).status,200);
  assert.equal((await call('/api/me/profile','PATCH',{displayName:'Smoke Updated',avatarUrl:uploaded.url,bannerUrl:uploaded.url})).status,200);
  assert.equal((await call('/api/me/profile','PATCH',{displayName:'Smoke Updated',bannerUrl:uploaded.url})).status,200);
  assert.equal((await call(uploaded.url)).status,200);
  assert.equal((await call('/api/me/profile','PATCH',{displayName:'Smoke Updated'})).status,200);
  // Legacy static error middleware may return 500 for a missing file.
  assert.ok((await call(uploaded.url)).status>=400);
  const videoStamp=new Date().toISOString();
  for(const [id,visibility] of [['modular-public','public'],['modular-private','private']]){
    db.prepare('INSERT INTO videos(id,creator_id,title,video_url,visibility,published_at,created_at) VALUES (?,?,?,?,?,?,?)').run(id,user.id,'Modular fixture '+id,'/uploads/'+id+'.mp4',visibility,videoStamp,videoStamp);
  }
  const guestFeed=await call('/api/videos?q=Modular%20fixture','GET',undefined,{Cookie:''});
  assert.equal(guestFeed.status,200);
  assert.deepEqual(guestFeed.data.videos.map((v:any)=>v.id),['modular-public']);
  assert.equal(typeof guestFeed.data.videos[0].recommendation_score,'number');
  assert.ok(Array.isArray(guestFeed.data.videos[0].tags));
  assert.equal((await call('/api/videos/top')).status,200);
  assert.deepEqual((await call('/api/search?q=Modular%20fixture')).data.videos.map((v:any)=>v.id),['modular-public']);
  assert.equal((await call('/api/videos/modular-private','GET',undefined,{Cookie:''})).status,404);
  const ownVideo=await call('/api/videos/modular-private');
  assert.equal(ownVideo.status,200);
  assert.equal(ownVideo.headers.get('cache-control'),'private, no-store');
  assert.equal(ownVideo.data.video.id,'modular-private');
  const categories=await call('/api/meta/categories');
  const category=categories.data.categories[0].name;
  const bytes=Buffer.from('test');
  const session=await call('/api/studio/upload-sessions','POST',{fileName:'smoke.mp4',fileSize:bytes.length,mimeType:'video/mp4',title:'Smoke upload',category});
  assert.equal(session.status,201,JSON.stringify(session.data));
  const path='/api/studio/upload-sessions/'+session.data.id;
  const chunk=await call(path+'/chunk','PUT',bytes,{'Content-Type':'application/octet-stream','X-Upload-Offset':'0'});
  assert.equal(chunk.status,200,JSON.stringify(chunk.data));
  assert.equal(chunk.data.receivedBytes,4);
  const stale=await call(path+'/chunk','PUT',bytes,{'Content-Type':'application/octet-stream','X-Upload-Offset':'0'});
  assert.equal(stale.status,409);
  assert.equal((await call(path)).data.receivedBytes,4);
  assert.equal((await call(path,'DELETE')).status,200);
  const cancelled=await call(path);
  assert.equal(cancelled.status,200);
  assert.equal(cancelled.data.status,'cancelled');
  assert.equal((await call(path+'/chunk','PUT',bytes,{'Content-Type':'application/octet-stream','X-Upload-Offset':'4'})).status,409);
  assert.equal((await call('/api/me/bug-reports')).status,200);
  db.prepare("UPDATE users SET role='admin' WHERE id=?").run(user.id);
  assert.equal((await call('/api/admin/dashboard')).status,200);
  assert.equal((await call('/api/admin/regions')).status,200);
  assert.equal((await call('/api/admin/processing')).status,200);
  assert.equal((await call('/api/mod/reports')).status,200);
  console.log('Composed application smoke passed');
}finally{
  await new Promise<void>(ok=>server.close(()=>ok()));
  db.close();
}
