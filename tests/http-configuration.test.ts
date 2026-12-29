import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import express, { type Express } from 'express';
import { readServerConfig, readServerPort } from '../src/server/config.ts';
import { createOriginGuard } from '../src/server/http/origin-guard.ts';
import { createRateLimits } from '../src/server/http/limits.ts';
import { registerBaseMiddleware, registerSpaAndErrorMiddleware } from '../src/server/http/middleware.ts';
import { ensureRegionSchema, updateRegionPolicy } from '../src/server/region-store.ts';

async function withServer(app:Express, run:(base:string)=>Promise<void>) {
  const server=app.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const address=server.address();
    assert.ok(address&&typeof address!=='string');
    await run('http://127.0.0.1:'+address.port);
  } finally {await new Promise<void>(ok=>server.close(()=>ok()));}
}

test('HTTP config preserves defaults and origin precedence',()=>{
  const config=readServerConfig({});
  assert.equal(config.port,4000);
  assert.equal(readServerPort({PORT:'4100'}),4100);
  assert.equal(config.discoveryConfig.enabled,false);
  assert.equal(config.playbackConfig.playbackEnabled,false);
  assert.equal(config.serviceConfig.enabled,false);
  assert.equal(config.localNodeId,'');
  assert.deepEqual([...config.allowedOrigins],['http://127.0.0.1:5173','http://localhost:5173']);
  assert.equal(config.allowLanOriginsInDev,true);
  const production=readServerConfig({NODE_ENV:'production',APP_ORIGINS:' https://a.example, https://b.example, ',ALLOWED_ORIGINS:'https://ignored.example'});
  assert.deepEqual([...production.allowedOrigins],['https://a.example','https://b.example']);
  assert.equal(production.allowLanOriginsInDev,false);
  assert.deepEqual([...readServerConfig({ALLOWED_ORIGINS:'https://legacy.example'}).allowedOrigins],['https://legacy.example']);
  assert.equal(readServerConfig({DEV_ALLOW_LAN_ORIGINS:'false'}).allowLanOriginsInDev,false);
});

test('HTTP config keeps regional switches independent and rejects invalid combinations',()=>{
  const config=readServerConfig({REGION_INSTANCE_CODE:'EU',REGION_NODE_ID:'eu-api-01',REGION_SERVICE_ENFORCEMENT:'true'});
  assert.equal(config.serviceConfig.enabled,true);
  assert.equal(config.serviceConfig.region,'EU');
  assert.equal(config.discoveryConfig.enabled,false);
  assert.equal(config.localNodeId,'eu-api-01');
  assert.throws(()=>readServerConfig({REGION_INSTANCE_CODE:'INVALID'}));
  assert.throws(()=>readServerConfig({REGION_NODE_ID:'../bad'}));
  assert.throws(()=>readServerConfig({REGION_SERVICE_ENFORCEMENT:'yes'}));
  assert.throws(()=>readServerConfig({REGION_PLAYBACK_ENFORCEMENT:'true'}));
  assert.equal(readServerConfig({REGION_DISCOVERY_FILTER:'true',REGION_PLAYBACK_ENFORCEMENT:'true'}).playbackConfig.playbackEnabled,true);
});

test('origin middleware preserves production allowlist, same-host and safe methods',async()=>{
  const app=express();
  app.use(createOriginGuard(readServerConfig({NODE_ENV:'production',APP_ORIGINS:'https://allowed.example'})));
  app.all('/write',(_req,res)=>res.sendStatus(200));
  await withServer(app,async base=>{
    const call=(origin?:string,method='POST')=>fetch(base+'/write',{method,headers:{Connection:'close',...(origin?{Origin:origin}:{})}});
    assert.equal((await call()).status,200);
    assert.equal((await call(base)).status,200);
    assert.equal((await call('https://allowed.example')).status,200);
    assert.equal((await call('https://evil.example')).status,403);
    assert.equal((await call('http://192.168.1.2:5173')).status,403);
    assert.equal((await call('not-a-url')).status,403);
    assert.equal((await call('https://evil.example','GET')).status,200);
  });
});

test('development LAN origins are allowed only under the existing HTTP rule',async()=>{
  const app=express();
  app.use(createOriginGuard(readServerConfig({NODE_ENV:'development'})));
  app.post('/write',(_req,res)=>res.sendStatus(200));
  await withServer(app,async base=>{
    const call=(origin:string)=>fetch(base+'/write',{method:'POST',headers:{Origin:origin,Connection:'close'}});
    assert.equal((await call('http://192.168.1.2:5173')).status,200);
    assert.equal((await call('https://192.168.1.2:5173')).status,403);
    assert.equal((await call('http://public.example')).status,403);
  });
});

test('one shared write limiter counts requests across routes, other limiter sets are independent',async()=>{
  const app=express();
  const limits=createRateLimits(), second=createRateLimits();
  app.post('/a',limits.writeLimit,(_req,res)=>res.sendStatus(200));
  app.post('/b',limits.writeLimit,(_req,res)=>res.sendStatus(200));
  app.post('/independent',second.writeLimit,(_req,res)=>res.sendStatus(200));
  await withServer(app,async base=>{
    const call=(path:string)=>fetch(base+path,{method:'POST',headers:{Connection:'close'}});
    for(let i=0;i<45;i++)assert.equal((await call(i%2?'/a':'/b')).status,200);
    assert.equal((await call('/b')).status,429);
    assert.equal((await call('/independent')).status,200);
  });
});

test('regional service gate still runs before body parser',async()=>{
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE videos(id TEXT PRIMARY KEY)');
  ensureRegionSchema(db);
  const app=express();
  registerBaseMiddleware(app,{db,serviceConfig:{enabled:true,region:'EU'},optionalUser:async()=>null});
  app.post('/api/write',(_req,res)=>res.sendStatus(200));
  registerSpaAndErrorMiddleware(app);
  try {
    updateRegionPolicy(db,'EU',{serviceMode:'disabled'},'admin');
    await withServer(app,async base=>{
      const response=await fetch(base+'/api/write',{method:'POST',headers:{'Content-Type':'application/json',Connection:'close'},body:'{broken'});
      assert.equal(response.status,503);
      assert.equal((await response.json()).code,'REGION_DISABLED');
      assert.ok(response.headers.get('content-security-policy'));
      updateRegionPolicy(db,'EU',{serviceMode:'active'},'admin');
      assert.equal((await fetch(base+'/api/write',{method:'POST',headers:{'Content-Type':'application/json',Connection:'close'},body:'{}'})).status,200);
    });
  }finally{db.close();}
});
