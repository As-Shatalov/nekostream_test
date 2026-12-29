import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { openDatabase } from '../src/server/database/connection.ts';
import { initializeSchema } from '../src/server/database/migrations.ts';
import { createAccountRepository } from '../src/server/modules/auth/repository.ts';
import { createAccountService, AccountAuthError } from '../src/server/modules/auth/service.ts';
import { registrationSchema, loginSchema } from '../src/server/modules/auth/validation.ts';
import type { AccountRepository, AccountRow } from '../src/server/modules/auth/types.ts';

const stamp='2026-01-01T00:00:00.000Z';
const credentials={email:'TEST@example.test',username:'Example_User',displayName:'  Example User  ',password:'fixture-password-123'};

test('registration validation preserves the current API constraints',()=>{
  assert.equal(registrationSchema.parse(credentials).username,'Example_User');
  assert.throws(()=>registrationSchema.parse({...credentials,username:'bad-name'}));
  assert.throws(()=>registrationSchema.parse({...credentials,password:'short'}));
  assert.throws(()=>loginSchema.parse({email:'invalid',password:'x'}));
});

test('registration uses a typed repository without opening SQLite and never returns password hashes',async()=>{
  let row:AccountRow|null=null;
  const accounts:AccountRepository={
    async insert(account){row={...account,avatar_url:'',banner_url:'',bio:'',comment_name_mode:'display_name',role:'user',suspended_until:null,banned_at:null,home_region:'UNASSIGNED',region_source:'unverified',account_storage_zone:'legacy'};},
    async findById(id){return row?.id===id?row:null;},
    async findByEmail(email){return row?.email===email?row:null;}
  };
  const service=createAccountService({accounts,now:()=>stamp,uid:()=>'account'});
  const user=await service.register(credentials);
  assert.equal(user.email,'test@example.test');assert.equal(user.username,'example_user');
  assert.equal(user.display_name,'Example User');
  assert.equal(user.created_at,stamp);
  assert.equal(Object.hasOwn(user,'password_hash'),false);
  const stored=await accounts.findById(user.id);
  assert.ok(stored);
  assert.notEqual(stored.password_hash,credentials.password);
  assert.equal(bcrypt.getRounds(stored.password_hash),12);
  assert.equal(await bcrypt.compare(credentials.password,stored.password_hash),true);
  assert.deepEqual(await service.sessionAccount(user.id),user);
  assert.equal(await service.sessionAccount('missing'),null);
});

test('SQLite account repository preserves uniqueness, regional defaults and login semantics',async()=>{
  const db=openDatabase(':memory:');
  try {
    initializeSchema(db);
    const accounts=createAccountRepository(db);
    let next=0;
    const service=createAccountService({accounts,now:()=>stamp,uid:()=>'u'+(++next)});
    const user=await service.register(credentials);
    assert.equal(user.home_region,'UNASSIGNED');
    assert.equal(user.account_storage_zone,'legacy');
    assert.equal(user.role,'user');
    await assert.rejects(service.register({...credentials,username:'different'}),/UNIQUE/);
    await assert.rejects(service.register({...credentials,email:'another@example.test'}),/UNIQUE/);
    const login=await service.login(credentials);
    assert.deepEqual(login,user);
    await assert.rejects(service.login({...credentials,password:'wrong'}),(e:unknown)=>e instanceof AccountAuthError&&e.status===401);
    await assert.rejects(service.login({...credentials,email:'missing@example.test'}),(e:unknown)=>e instanceof AccountAuthError&&e.status===401);
    db.prepare("UPDATE users SET role='admin',home_region='EU',region_source='manual_review' WHERE id=?").run(user.id);
    assert.equal((await service.sessionAccount(user.id))?.role,'admin');
    assert.equal((await service.sessionAccount(user.id))?.home_region,'EU');
    db.prepare('UPDATE users SET banned_at=? WHERE id=?').run(stamp,user.id);
    await assert.rejects(service.login(credentials),(e:unknown)=>e instanceof AccountAuthError&&e.status===403);
    // Session lookup retains account status; requireAuth performs the ban/suspension checks.
    assert.equal((await service.sessionAccount(user.id))?.banned_at,stamp);
    db.prepare('DELETE FROM users WHERE id=?').run(user.id);
    assert.equal(await service.sessionAccount(user.id),null);
  }finally{db.close();}
});
