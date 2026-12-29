import { DatabaseSync } from 'node:sqlite';
import { constants, chmodSync, copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const MEDIA_DIRS = ['uploads','transcoded','bug-reports','profile-media','upload-sessions'] as const;
const DB_NAME = 'nekostream.db';
type Entry = { path: string; bytes: number; sha256: string };
type Manifest = { format: 1; createdAt: string; files: Entry[] };

function requireFile(path: string) {
  if (!lstatSync(path).isFile()) throw new Error('Expected regular file: ' + path);
}
function requireDir(path: string) {
  if (!lstatSync(path).isDirectory()) throw new Error('Expected real directory (no symlinks): ' + path);
}
function portableName(name: string) {
  if (!/^[A-Za-z0-9_.-]+$/.test(name) || name === '.' || name === '..' || name.endsWith('.') ||
      /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) throw new Error('Unsupported file name: ' + name);
}
function contains(parent: string, child: string) {
  const rel=relative(parent,child);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+sep));
}
function newDestination(path: string) {
  const abs=resolve(path);
  const target=join(realpathSync(dirname(abs)),basename(abs));
  if (existsSync(target)) throw new Error('Destination already exists: ' + target);
  return target;
}
function makeDir(path: string) { mkdirSync(path,{mode:0o700}); }
function privateFile(path: string) { chmodSync(path,0o600); }
async function digest(path: string): Promise<{bytes:number;sha256:string}> {
  requireFile(path);
  const hash=createHash('sha256'); let bytes=0;
  for await (const chunk of createReadStream(path)) {
    const data=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    bytes+=data.length;hash.update(data);
  }
  return {bytes,sha256:hash.digest('hex')};
}
function copy(source: string,target: string) {
  requireFile(source);
  copyFileSync(source,target,constants.COPYFILE_EXCL);
  privateFile(target);
}
function sortedNames(path: string) { return readdirSync(path).sort(); }

async function walk(root: string, prefix: string, dest?: string): Promise<Entry[]> {
  requireDir(root);
  const out:Entry[]=[];
  for(const name of sortedNames(root)) {
    portableName(name);
    const source=join(root,name), key=prefix+'/'+name;
    const target=dest===undefined?undefined:join(dest,name);
    const stat=lstatSync(source);
    if(stat.isDirectory()) {
      if(target!==undefined) makeDir(target);
      out.push(...await walk(source,key,target));
    } else if(stat.isFile()) {
      if(target!==undefined) copy(source,target);
      out.push({path:key,...await digest(target??source)});
    } else throw new Error('Symlinks and special files are not supported: '+source);
  }
  return out;
}
function checkDatabase(path: string) {
  requireFile(path);
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    const rows=db.prepare('PRAGMA integrity_check').all();
    if(rows.length!==1 || Object.values(rows[0])[0]!=='ok') throw new Error('SQLite integrity check failed');
    const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('users','videos')").all();
    if(tables.length!==2) throw new Error('Not a NekoStream database');
  } finally {db.close();}
}
function snapshotDatabase(source: string,target: string) {
  requireFile(source);
  const db=new DatabaseSync(source,{readOnly:true});
  try {
    db.exec('PRAGMA busy_timeout=5000');
    // SQLite itself builds a consistent standalone database, including committed WAL data.
    db.prepare('VACUUM INTO ?').run(target);
  } finally {db.close();}
  privateFile(target);
  checkDatabase(target);
}
async function scanData(root: string): Promise<Entry[]> {
  requireDir(root);
  const names=sortedNames(root);
  const expected=[DB_NAME,...MEDIA_DIRS].sort();
  if(JSON.stringify(names)!==JSON.stringify(expected)) throw new Error('Unexpected or missing backup data entries');
  const files:Entry[]=[{path:DB_NAME,...await digest(join(root,DB_NAME))}];
  for(const dir of MEDIA_DIRS) files.push(...await walk(join(root,dir),dir));
  return files;
}
function sameFiles(expected: unknown, actual: Entry[]) {
  if(!Array.isArray(expected) || expected.length!==actual.length) return false;
  return actual.every((entry,i)=>{
    const row=expected[i];
    return row && typeof row==='object' && row.path===entry.path && row.bytes===entry.bytes && row.sha256===entry.sha256;
  });
}

/** Caller must stop all writers (API, workers, FFmpeg) for database/media consistency. */
export async function createOfflineBackup(options:{dataDir:string;databaseFile:string;destination:string}) {
  requireDir(options.dataDir); requireFile(options.databaseFile);
  const sourceData=realpathSync(options.dataDir), sourceDb=realpathSync(options.databaseFile);
  const destination=newDestination(options.destination);
  if(contains(sourceData,destination)||contains(destination,sourceData)||contains(destination,sourceDb))
    throw new Error('Backup destination must be outside source data');
  makeDir(destination);
  try {
    const data=join(destination,'data');makeDir(data);
    snapshotDatabase(sourceDb,join(data,DB_NAME));
    const files:Entry[]=[{path:DB_NAME,...await digest(join(data,DB_NAME))}];
    for(const dir of MEDIA_DIRS) {
      const source=join(sourceData,dir), target=join(data,dir);
      makeDir(target);
      // A fresh installation can legitimately lack an unused media directory.
      let stat;
      try {stat=lstatSync(source);} catch(e) {if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
      if(stat) files.push(...await walk(source,dir,target));
    }
    const manifest:Manifest={format:1,createdAt:new Date().toISOString(),files};
    writeFileSync(join(destination,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
    return await verifyBackup(destination);
  } catch(error) {
    rmSync(destination,{recursive:true,force:true});
    throw error;
  }
}

export async function verifyBackup(bundle: string) {
  requireDir(bundle);
  if(JSON.stringify(sortedNames(bundle))!==JSON.stringify(['data','manifest.json'])) throw new Error('Incomplete or unexpected backup bundle');
  const manifestPath=join(bundle,'manifest.json');
  requireFile(manifestPath);
  const manifest=JSON.parse(readFileSync(manifestPath,'utf8')) as Manifest;
  if(!manifest || manifest.format!==1 || typeof manifest.createdAt!=='string') throw new Error('Unsupported backup manifest');
  const data=join(bundle,'data');
  const files=await scanData(data);
  if(!sameFiles(manifest.files,files)) throw new Error('Backup manifest mismatch (missing, added or corrupted files)');
  checkDatabase(join(data,DB_NAME));
  return {createdAt:manifest.createdAt,files:files.length,bytes:files.reduce((sum,row)=>sum+row.bytes,0)};
}

/** Restore only into a NEW directory; never replace the running installation. */
export async function restoreBackup(bundle: string, output: string) {
  requireDir(bundle);
  const source=realpathSync(bundle), target=newDestination(output);
  if(contains(source,target)||contains(target,source)) throw new Error('Restore destination overlaps backup');
  await verifyBackup(source);
  const data=join(source,'data');
  const manifest=JSON.parse(readFileSync(join(source,'manifest.json'),'utf8')) as Manifest;
  makeDir(target);
  try {
    copy(join(data,DB_NAME),join(target,DB_NAME));
    for(const dir of MEDIA_DIRS) {
      const dest=join(target,dir);makeDir(dest);
      await walk(join(data,dir),dir,dest);
    }
    const files=await scanData(target);
    if(!sameFiles(manifest.files,files)) throw new Error('Restored data checksum mismatch');
    checkDatabase(join(target,DB_NAME));
    return {files:files.length,bytes:files.reduce((sum,row)=>sum+row.bytes,0)};
  } catch(error) {
    rmSync(target,{recursive:true,force:true});
    throw error;
  }
}
