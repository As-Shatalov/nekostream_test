import 'dotenv/config';
import { getLocalStorage } from '../src/server/storage.ts';
import { createS3MediaTransfer,readS3Config } from '../src/server/s3-media-transfer.ts';

async function main(){
  const [action,area,key,offline,...extra]=process.argv.slice(2);
  if(extra.length||!['check','copy','verify'].includes(action))throw new Error('Invalid S3 command');
  if(action==='check' && area!==undefined)throw new Error('Usage: npm run storage:s3:check');
  if(action!=='check' && ((area!=='uploads'&&area!=='transcoded')||!key||offline!=='--offline'))
    throw new Error('Usage: npm run storage:s3:copy (or storage:s3:verify) -- <uploads|transcoded> <relative-key> --offline');
  const transfer=createS3MediaTransfer(readS3Config({S3_MEDIA_BUCKET:process.env.S3_MEDIA_BUCKET,S3_MEDIA_PREFIX:process.env.S3_MEDIA_PREFIX,S3_MEDIA_REGION:process.env.S3_MEDIA_REGION,S3_MEDIA_ENDPOINT:process.env.S3_MEDIA_ENDPOINT,S3_MEDIA_PROFILE:process.env.S3_MEDIA_PROFILE,AWS_CLI_PATH:process.env.AWS_CLI_PATH}));
  if(action==='check'){
    await transfer.check();
    console.log('S3 bucket is reachable with current credentials (HEAD only; object access and privacy not verified).');
    return;
  }
  if(area!=='uploads'&&area!=='transcoded')throw new Error('Invalid area');
  const local=getLocalStorage(),segments=key.split('/');
  const result=action==='copy'?await transfer.copy(local,area,segments):await transfer.verify(local,area,segments);
  console.log('Verified remote media:',result);
}
main().catch(error=>{
  console.error('S3 media operation failed:',error instanceof Error?error.message:String(error));
  process.exitCode=1;
});
