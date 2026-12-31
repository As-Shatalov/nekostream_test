import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,rmSync,existsSync,readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/server/database/connection.ts';
import { initializeSchema } from '../src/server/database/migrations.ts';
import { createLocalStorage,readStorageConfig,STORAGE_AREAS } from '../src/server/storage.ts';
import { createProfileRepository } from '../src/server/modules/profile/repository.ts';
import { createProfileService } from '../src/server/modules/profile/service.ts';
import { profileSchema } from '../src/server/modules/profile/validation.ts';

const image=Buffer.from([0xff,0xd8,0xff,0xe0,0,0,0,0]);
function fixture() {
  const root=mkdtempSync(join(tmpdir(),'neko-profile-'));
  for(const area of STORAGE_AREAS)mkdirSync(join(root,area));
  const storage=createLocalStorage(readStorageConfig({MEDIA_STORAGE_ROOT:root}));
  const db=openDatabase(':memory:');
  initializeSchema(db);
  db.exec("INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES ('u','u@example.test','user','User','hash','2026-01-01'),('other','other@example.test','other','Other','hash','2026-01-01')");
  const profiles=createProfileRepository(db);
  let next=0;
  const service=createProfileService({profiles,storage,uid:()=>String(++next),clock:()=>1000});
  return {root,storage,db,profiles,service,close(){db.close();rmSync(root,{recursive:true,force:true});}};
}
const input=(fields:Record<string,unknown>={})=>profileSchema.parse({displayName:'  New Name  ',bio:'  About  ',...fields});

test('profile validation retains existing defaults and constraints',()=>{
  assert.deepEqual(profileSchema.parse({displayName:'Name'}),{displayName:'Name',bio:'',avatarUrl:'',bannerUrl:'',commentNameMode:'display_name'});
  assert.throws(()=>profileSchema.parse({displayName:'x'}));
  assert.throws(()=>input({bio:'x'.repeat(501)}));
  assert.throws(()=>input({commentNameMode:'bad'}));
});

test('profile upload uses storage abstraction, preserves URLs and rejects malformed files',async()=>{
  const f=fixture();
  try {
    const url=await f.service.uploadImage('u','avatar',{buffer:image,mimetype:'image/jpeg'});
    assert.equal(url,'/profile-media/u/avatar-1000-1.jpg');
    assert.deepEqual(readFileSync(f.storage.localPathFromUrl('profile-media',url)),image);
    await assert.rejects(f.service.uploadImage('u','invalid',{buffer:image,mimetype:'image/jpeg'}),/Неизвестный/);
    await assert.rejects(f.service.uploadImage('u','avatar'),/Выбери/);
    await assert.rejects(f.service.uploadImage('u','banner',{buffer:Buffer.from('bad'),mimetype:'image/png'}),/не похож/);
    assert.equal(f.db.prepare("SELECT avatar_url FROM users WHERE id='u'").get()?.avatar_url,'');
  }finally{f.close();}
});

test('profile update normalizes fields and does not expose password hash or mutate roles',async()=>{
  const f=fixture();
  try {
    f.db.exec("UPDATE users SET role='admin',home_region='EU' WHERE id='u'");
    const user=await f.service.update('u',input({avatarUrl:'https://example.test/a.jpg',commentNameMode:'username'}));
    assert.ok(user);
    assert.equal(user.display_name,'New Name');
    assert.equal(user.bio,'About');
    assert.equal(user.comment_name_mode,'username');
    assert.equal(user.role,'admin');
    assert.equal(user.home_region,'EU');
    assert.equal(Object.hasOwn(user,'password_hash'),false);
    await assert.rejects(f.service.update('u',input({avatarUrl:'file:///etc/file'})),/Некорректный/);
    assert.equal(f.db.prepare("SELECT avatar_url FROM users WHERE id='u'").get()?.avatar_url,'https://example.test/a.jpg');
  }finally{f.close();}
});

test('cleanup retains shared avatar/banner and never removes another account file',async()=>{
  const f=fixture();
  try{
    const shared=await f.service.uploadImage('u','avatar',{buffer:image,mimetype:'image/jpeg'});
    const foreign=await f.service.uploadImage('other','avatar',{buffer:image,mimetype:'image/jpeg'});
    const ownPath=f.storage.localPathFromUrl('profile-media',shared);
    const foreignPath=f.storage.localPathFromUrl('profile-media',foreign);
    await f.service.update('u',input({avatarUrl:shared,bannerUrl:shared}));
    await f.service.update('u',input({avatarUrl:foreign,bannerUrl:shared}));
    assert.equal(existsSync(ownPath),true);
    await f.service.update('u',input());
    assert.equal(existsSync(ownPath),false);
    assert.equal(existsSync(foreignPath),true);
  }finally{f.close();}
});

test('failed database update rolls back and retains old image',async()=>{
  const f=fixture();
  try{
    const url=await f.service.uploadImage('u','avatar',{buffer:image,mimetype:'image/jpeg'});
    await f.service.update('u',input({avatarUrl:url}));
    f.db.exec("CREATE TRIGGER reject_profile BEFORE UPDATE OF display_name ON users BEGIN SELECT RAISE(ABORT,'profile fixture failure'); END");
    await assert.rejects(f.service.update('u',input()),/profile fixture failure/);
    assert.equal(f.db.prepare("SELECT avatar_url FROM users WHERE id='u'").get()?.avatar_url,url);
    assert.ok(existsSync(f.storage.localPathFromUrl('profile-media',url)));
    f.db.exec('DROP TRIGGER reject_profile');
    await f.service.update('u',input());
    assert.equal(existsSync(f.storage.localPathFromUrl('profile-media',url)),false);
  }finally{f.close();}
});

test('profile service works with injected repository and storage without SQLite or filesystem',async()=>{
  const removed:string[]=[];
  const storage={
    async write(){},
    async remove(_area:string,key:readonly string[]){removed.push(key.join('/'));throw new Error('simulated cleanup failure');},
    publicUrl(_area:string,...key:string[]){return '/profile-media/'+key.join('/');}
  };
  const old='/profile-media/u/old.jpg';
  const account={id:'u',email:'u@example.test',username:'user',display_name:'User',password_hash:'hash',avatar_url:old,banner_url:'',bio:'',comment_name_mode:'display_name' as const,role:'user' as const,suspended_until:null,banned_at:null,created_at:'2026-01-01',home_region:'UNASSIGNED',region_source:'unverified',account_storage_zone:'legacy'};
  const service=createProfileService({storage,uid:()=> 'id',profiles:{
    async update(_id,fields){return {previous:{avatar_url:old,banner_url:''},account:{...account,...fields}};}
  }});
  const result=await service.update('u',input());
  assert.equal(result?.display_name,'New Name');
  assert.deepEqual(removed,['u/old.jpg']);
  assert.equal(Object.hasOwn(result!,'password_hash'),false);
});
