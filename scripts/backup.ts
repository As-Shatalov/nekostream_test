import 'dotenv/config';
import { resolve } from 'node:path';
import { getLocalStorage } from '../src/server/storage.ts';
import { createOfflineBackup, verifyBackup, restoreBackup } from '../src/server/offline-backup.ts';

async function main() {
  const [command,...args]=process.argv.slice(2);
  if(command==='create' && args.length===2 && args[1]==='--offline') {
    const result=await createOfflineBackup({
      dataDir:getLocalStorage().root,
      databaseFile:resolve(process.env.DATABASE_FILE || './data/nekostream.db'),
      destination:args[0]
    });
    console.log('Backup verified:',result);
  } else if(command==='verify' && args.length===1) {
    console.log('Backup verified:',await verifyBackup(args[0]));
  } else if(command==='restore' && args.length===2) {
    console.log('Restored into new directory:',await restoreBackup(args[0],args[1]));
  } else {
    throw new Error('Usage: backup:create -- <new-bundle-dir> --offline | backup:verify -- <bundle-dir> | backup:restore -- <bundle-dir> <new-data-dir>. Stop API and workers before create; restore never overwrites.');
  }
}
main().catch(error=>{
  console.error('Backup operation failed:',error instanceof Error?error.message:String(error));
  process.exitCode=1;
});
