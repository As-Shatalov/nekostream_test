import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storagePublicUrl, type LocalStorageAdapter } from './storage.ts';

export type S3MediaArea = 'uploads' | 'transcoded';
export type S3Config = {bucket:string;prefix:string;region:string;endpoint?:string;profile?:string;binary:string};
type Env = Partial<Record<'S3_MEDIA_BUCKET'|'S3_MEDIA_PREFIX'|'S3_MEDIA_REGION'|'S3_MEDIA_ENDPOINT'|'S3_MEDIA_PROFILE'|'AWS_CLI_PATH',string>>;
type Runner = (args:string[])=>Promise<void>;
export function readS3Config(env:Env):S3Config {
  const bucket=env.S3_MEDIA_BUCKET??'',prefix=env.S3_MEDIA_PREFIX??'',region=env.S3_MEDIA_REGION??'';
  if(!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error('S3_MEDIA_BUCKET: expected a DNS-compatible bucket name (3–63 chars, no dots)');
  if(!prefix || prefix.length>200 || !prefix.split('/').every(s=>/^[a-z0-9][a-z0-9_-]*$/.test(s))) throw new Error('S3_MEDIA_PREFIX: expected nonempty lowercase namespace');
  if(!/^[a-z0-9][a-z0-9-]{0,62}$/.test(region)) throw new Error('S3_MEDIA_REGION is required');
  let endpoint:string|undefined;
  if(env.S3_MEDIA_ENDPOINT){
    const u=new URL(env.S3_MEDIA_ENDPOINT);
    if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.pathname!=='/') throw new Error('S3_MEDIA_ENDPOINT must be an HTTPS origin without credentials or path');
    endpoint=u.origin;
  }
  const profile=env.S3_MEDIA_PROFILE||undefined;
  if(profile && !/^[A-Za-z0-9_.-]+$/.test(profile)) throw new Error('Invalid S3_MEDIA_PROFILE');
  return {bucket,prefix,region,endpoint,profile,binary:env.AWS_CLI_PATH||'aws'};
}
function mediaKey(config:S3Config,area:S3MediaArea,segments:readonly string[]) {
  if(area!=='uploads'&&area!=='transcoded') throw new Error('Only video originals and transcoded media are supported');
  // Reuse canonical URL/key shape validation, but never expose S3 URLs.
  storagePublicUrl(area,...segments);
  const key=[config.prefix,area,...segments].join('/');
  if(Buffer.byteLength(key)>1024)throw new Error('S3 object key too long');
  return key;
}
const execute=promisify(execFile);
function awsRunner(config:S3Config):Runner {
  return async args=>{
    try {
      await execute(config.binary,args,{
        shell:false,windowsHide:true,timeout:30*60*1000,maxBuffer:1024*1024,
        env:{...process.env,AWS_PAGER:'',AWS_CLI_AUTO_PROMPT:'off'}
      });
    } catch {
      // AWS stderr and subprocess errors can contain private paths/configuration.
      throw new Error('AWS CLI operation failed: '+args[1]+'. Check CLI version, credentials, permissions, endpoint and object conflicts.');
    }
  };
}
async function fingerprint(path:string) {
  const stat=await lstat(path);
  if(!stat.isFile())throw new Error('Expected regular media file');
  // Single PUT only; keep conservative limit below S3 single-object PUT maximum.
  if(stat.size>5_000_000_000)throw new Error('Files above 5 GB require future multipart support');
  const hash=createHash('sha256');let bytes=0;
  for await(const chunk of createReadStream(path)){hash.update(chunk);bytes+=chunk.length;}
  if(bytes!==stat.size)throw new Error('Media changed during read');
  return {bytes,sha256:hash.digest('base64')};
}
export function createS3MediaTransfer(config:S3Config,run:Runner=awsRunner(config)) {
  const common=['--region',config.region,'--no-cli-pager','--no-cli-auto-prompt','--output','json',
    ...(config.endpoint?['--endpoint-url',config.endpoint]:[]),...(config.profile?['--profile',config.profile]:[])];
  const command=(operation:string,args:string[])=>run(['s3api',operation,...common,'--bucket',config.bucket,...args]);
  async function verify(local:LocalStorageAdapter,area:S3MediaArea,segments:readonly string[]){
    const key=mediaKey(config,area,segments);
    const source=local.localPath(area,...segments);
    const expected=await fingerprint(source);
    const temp=await mkdtemp(join(tmpdir(),'neko-s3-'));
    try {
      const file=join(temp,'object');
      await command('get-object',['--key',key,file]);
      const actual=await fingerprint(file);
      if(actual.bytes!==expected.bytes||actual.sha256!==expected.sha256)throw new Error('Remote object checksum mismatch');
      return {key,...expected};
    }finally{await rm(temp,{recursive:true,force:true});}
  }
  return {
    async check(){await command('head-bucket',[]);},
    key:(area:S3MediaArea,segments:readonly string[])=>mediaKey(config,area,segments),
    verify,
    async copy(local:LocalStorageAdapter,area:S3MediaArea,segments:readonly string[]){
      const key=mediaKey(config,area,segments),path=local.localPath(area,...segments);
      const expected=await fingerprint(path);
      // Conditional PUT, never fall back to unconditional overwrite. A provider
      // must support and honor If-None-Match and SHA-256 integrity headers.
      await command('put-object',['--key',key,'--body',path,'--if-none-match','*','--checksum-algorithm','SHA256','--checksum-sha256',expected.sha256]);
      const result=await verify(local,area,segments);
      if(result.bytes!==expected.bytes||result.sha256!==expected.sha256)throw new Error('Local media changed during copy');
      return result;
    }
  };
}
