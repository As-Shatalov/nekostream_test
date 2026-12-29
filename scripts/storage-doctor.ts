import 'dotenv/config';
import { getLocalStorage, STORAGE_AREAS } from '../src/server/storage.ts';

try {
  const storage=getLocalStorage();
  console.log('NekoStream local storage');
  console.log('Driver:',storage.driver);
  console.log('Root:',storage.root);
  for(const area of STORAGE_AREAS) console.log('OK',area,storage.directory(area));
  console.log('Storage layout validated. Upload staging and originals share a filesystem.');
  console.log('No file write, free space, remote availability or database-reference test was performed.');
} catch(error) {
  console.error('Storage configuration error:',error instanceof Error?error.message:String(error));
  process.exitCode=1;
}
