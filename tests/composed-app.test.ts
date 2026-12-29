import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

test('composed HTTP application works with isolated real database and no workers',()=>{
  const root=mkdtempSync(join(tmpdir(),'neko-app-smoke-'));
  try{
    const env={...process.env,NODE_ENV:'test',DATABASE_FILE:join(root,'data','nekostream.db'),MEDIA_STORAGE_DRIVER:'local',MEDIA_STORAGE_ROOT:join(root,'data'),JWT_SECRET:'test-only-composed-app-secret-12345678901234567890',REGION_INSTANCE_CODE:'GLOBAL',REGION_DISCOVERY_FILTER:'false',REGION_PLAYBACK_ENFORCEMENT:'false',REGION_SERVICE_ENFORCEMENT:'false',REGION_NODE_ID:'',TWILIO_ACCOUNT_SID:'',TWILIO_AUTH_TOKEN:'',TWILIO_VERIFY_SERVICE_SID:'',PHONE_HASH_SECRET:'',DOTENV_CONFIG_PATH:join(root,'no-env')};
    const run=spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),fileURLToPath(new URL('./fixtures/composed-app-smoke.ts',import.meta.url))],{cwd:root,env,encoding:'utf8',timeout:60_000});
    assert.equal(run.error,undefined);
    assert.equal(run.status,0,run.stdout+'\n'+run.stderr);
    assert.match(run.stdout,/Composed application smoke passed/);
  }finally{rmSync(root,{recursive:true,force:true});}
});
