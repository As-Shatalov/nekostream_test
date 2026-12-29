import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { STORAGE_AREAS,createLocalStorage,readStorageConfig } from '../src/server/storage.ts';
import { createS3MediaTransfer,readS3Config } from '../src/server/s3-media-transfer.ts';

const env={S3_MEDIA_BUCKET:'neko-test',S3_MEDIA_PREFIX:'nekostream/eu',S3_MEDIA_REGION:'eu-west-1',S3_MEDIA_ENDPOINT:'https://s3.example.com/',S3_MEDIA_PROFILE:'neko-test'};
const config=readS3Config(env);
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'neko-s3-test-'));
  for(const area of STORAGE_AREAS)mkdirSync(join(root,area));
  const local=createLocalStorage(readStorageConfig({MEDIA_STORAGE_ROOT:root}));
  writeFileSync(local.localPath('uploads','video.mp4'),'sample video bytes');
  return {root,local};
}
function fake(){
  const objects=new Map<string,Buffer>(),calls:string[][]=[];
  const run=async(args:string[])=>{
    calls.push(args);
    const get=(flag:string)=>args[args.indexOf(flag)+1];
    const key=get('--key');
    if(args[1]==='head-bucket')return;
    if(args[1]==='put-object'){
      if(objects.has(key))throw new Error('Precondition failed');
      const data=readFileSync(get('--body'));
      assert.equal(get('--if-none-match'),'*');
      assert.equal(get('--checksum-algorithm'),'SHA256');
      assert.equal(get('--checksum-sha256'),createHash('sha256').update(data).digest('base64'));
      objects.set(key,data);return;
    }
    if(args[1]==='get-object'){
      const data=objects.get(key);
      if(!data)throw new Error('Object not found');
      writeFileSync(args.at(-1)!,data);return;
    }
    throw new Error('Unexpected operation');
  };
  return {objects,calls,run};
}

test('S3 configuration validates namespace, bucket and HTTPS endpoint',()=>{
  assert.equal(config.endpoint,'https://s3.example.com');
  for(const change of [{S3_MEDIA_BUCKET:''},{S3_MEDIA_BUCKET:'../bad'},{S3_MEDIA_PREFIX:''},{S3_MEDIA_PREFIX:'eu/../ru'},{S3_MEDIA_REGION:''},{S3_MEDIA_ENDPOINT:'http://example.com'},{S3_MEDIA_ENDPOINT:'https://u:p@example.com'},{S3_MEDIA_ENDPOINT:'https://example.com/path'},{S3_MEDIA_ENDPOINT:'https://example.com/?secret=x'}]){
    assert.throws(()=>readS3Config({...env,...change}));
  }
});
test('remote keys isolate namespace and reject private staging, aliases and unexpected shapes',()=>{
  const t=createS3MediaTransfer(config,async()=>{throw new Error('No network');});
  assert.equal(t.key('uploads',['video.mp4']),'nekostream/eu/uploads/video.mp4');
  assert.equal(t.key('transcoded',['id','720p','seg.ts']),'nekostream/eu/transcoded/id/720p/seg.ts');
  for(const key of [['../video.mp4'],['%2e%2e'],['folder','video.mp4'],['file:stream'],[]])assert.throws(()=>t.key('uploads',key));
  assert.throws(()=>t.key('upload-sessions' as any,['pending.part']));
  assert.throws(()=>t.key('profile-media' as any,['u','avatar.png']));
});
test('check runs HEAD bucket only, with configured endpoint and profile',async()=>{
  const f=fake(),t=createS3MediaTransfer(config,f.run);
  await t.check();
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0][1],'head-bucket');
  assert.ok(f.calls[0].includes('https://s3.example.com'));
  assert.ok(f.calls[0].includes('neko-test'));
  assert.equal(f.objects.size,0);
});
test('copy is conditional, checks full downloaded bytes and keeps the local original',async()=>{
  const {root,local}=fixture();
  const f=fake(),t=createS3MediaTransfer(config,f.run);
  try{
    const result=await t.copy(local,'uploads',['video.mp4']);
    assert.equal(result.key,'nekostream/eu/uploads/video.mp4');
    assert.equal(result.sha256,createHash('sha256').update('sample video bytes').digest('base64'));
    assert.equal(result.bytes,18);
    assert.deepEqual(f.calls.map(c=>c[1]),['put-object','get-object']);
    assert.equal(readFileSync(local.localPath('uploads','video.mp4'),'utf8'),'sample video bytes');
    assert.equal(existsSync(f.calls[1].at(-1)!),false);
    assert.deepEqual(await t.verify(local,'uploads',['video.mp4']),result);
    assert.equal(f.calls.at(-1)![1],'get-object');
  }finally{rmSync(root,{recursive:true,force:true});}
});
test('existing remote object is not overwritten or deleted when conditional PUT fails',async()=>{
  const {root,local}=fixture();
  const f=fake(),t=createS3MediaTransfer(config,f.run);
  try{
    const key=t.key('uploads',['video.mp4']);
    f.objects.set(key,Buffer.from('existing'));
    await assert.rejects(t.copy(local,'uploads',['video.mp4']),/Precondition/);
    assert.equal(f.objects.get(key)?.toString(),'existing');
    assert.deepEqual(f.calls.map(c=>c[1]),['put-object']);
    assert.equal(readFileSync(local.localPath('uploads','video.mp4'),'utf8'),'sample video bytes');
  }finally{rmSync(root,{recursive:true,force:true});}
});
test('verification detects corrupted remote bytes and removes temporary file even on failure',async()=>{
  const {root,local}=fixture();
  const f=fake(),t=createS3MediaTransfer(config,f.run);
  try{
    f.objects.set(t.key('uploads',['video.mp4']),Buffer.from('sample video byteS'));
    await assert.rejects(t.verify(local,'uploads',['video.mp4']),/checksum mismatch/);
    assert.equal(existsSync(f.calls[0].at(-1)!),false);
    assert.equal(readFileSync(local.localPath('uploads','video.mp4'),'utf8'),'sample video bytes');
  }finally{rmSync(root,{recursive:true,force:true});}
});
test('missing source fails before sending a remote request',async()=>{
  const {root,local}=fixture();
  const f=fake(),t=createS3MediaTransfer(config,f.run);
  try{
    await assert.rejects(t.copy(local,'uploads',['missing.mp4']));
    assert.equal(f.calls.length,0);
  }finally{rmSync(root,{recursive:true,force:true});}
});
