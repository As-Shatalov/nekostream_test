import { lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export const STORAGE_AREAS = ['uploads','transcoded','bug-reports','profile-media','upload-sessions'] as const;
export type StorageArea = typeof STORAGE_AREAS[number];
export type PublicStorageArea = Exclude<StorageArea,'upload-sessions'>;

const PUBLIC_PREFIX: Record<PublicStorageArea,string> = {
  uploads:'/uploads',transcoded:'/media','bug-reports':'/bug-media','profile-media':'/profile-media'
};

export function validStorageSegment(segment: string): boolean {
  return typeof segment === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(segment) &&
    !segment.endsWith('.') && !/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(segment);
}
function requireSegments(segments: readonly string[]) {
  if (!segments.length || !segments.every(validStorageSegment)) throw new Error('Invalid storage key');
}
function requireArea(area: StorageArea) {
  if (!STORAGE_AREAS.includes(area)) throw new Error('Invalid storage area');
}
function prefixFor(area: PublicStorageArea) {
  if (!Object.hasOwn(PUBLIC_PREFIX,area)) throw new Error('Storage area is not public-addressable');
  return PUBLIC_PREFIX[area];
}
function requirePublicKey(area:PublicStorageArea,segments:readonly string[]) {
  requireSegments(segments);
  prefixFor(area);
  if ((area==='uploads'||area==='bug-reports') && segments.length!==1 ||
      area==='profile-media' && segments.length!==2 || area==='transcoded' && segments.length<2)
    throw new Error('Invalid public storage key');
}
export function storagePublicUrl(area:PublicStorageArea,...segments:string[]) {
  requirePublicKey(area,segments);
  return prefixFor(area)+'/'+segments.join('/');
}
export function storageKeyFromUrl(area:PublicStorageArea,url:string):string[] {
  const prefix=prefixFor(area)+'/';
  if (!url.startsWith(prefix)) throw new Error('Unexpected storage URL');
  const segments=url.slice(prefix.length).split('/');
  requirePublicKey(area,segments);
  return segments;
}
export function readStorageConfig(env:{MEDIA_STORAGE_ROOT?:string;MEDIA_STORAGE_DRIVER?:string}={}) {
  const driver=env.MEDIA_STORAGE_DRIVER??'local';
  if (driver!=='local') throw new Error('Unsupported MEDIA_STORAGE_DRIVER; only local is implemented');
  const configured=env.MEDIA_STORAGE_ROOT;
  if(configured!==undefined && !configured.trim()) throw new Error('MEDIA_STORAGE_ROOT must not be empty');
  const root=resolve(configured??'./data');
  return {driver:'local' as const,root,customRoot:root!==resolve('./data')};
}
export type StorageConfig=ReturnType<typeof readStorageConfig>;

function entry(path:string) {
  try{return lstatSync(path);}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
}
function directory(path:string,create:boolean) {
  const stat=entry(path);
  if(!stat && create) mkdirSync(path,{recursive:true});
  if(!lstatSync(path).isDirectory()) throw new Error('Storage directory must be a real directory: '+path);
}

/** Logical key contract for storage operations. URL generation is independent
 * of disk location. Local working paths are intentionally a separate capability
 * needed by Multer, chunk appends, Express static and FFmpeg. */
export interface StorageAdapter {
  readonly driver:string;
  publicUrl(area:PublicStorageArea,...segments:string[]):string;
  write(area:StorageArea,segments:readonly string[],data:Uint8Array,exclusive?:boolean):Promise<void>;
  remove(area:StorageArea,segments:readonly string[]):Promise<void>;
  move(from:StorageArea,source:readonly string[],to:StorageArea,destination:readonly string[]):Promise<void>;
}
export interface LocalStorageAdapter extends StorageAdapter {
  readonly driver:'local';
  readonly root:string;
  directory(area:StorageArea):string;
  localPath(area:StorageArea,...segments:string[]):string;
  localPathFromUrl(area:PublicStorageArea,url:string):string;
  ensureDirectory(area:StorageArea,...segments:string[]):string;
}

export function createLocalStorage(config:StorageConfig):LocalStorageAdapter {
  if(config.driver!=='local') throw new Error('Unsupported storage driver');
  // A non-default root must be provisioned by the operator. Never silently
  // switch to an empty/missing disk after a typo in configuration.
  directory(config.root,!config.customRoot);
  const root=realpathSync(config.root);
  for(const area of STORAGE_AREAS) directory(join(root,area),!config.customRoot);
  if(statSync(join(root,'uploads')).dev!==statSync(join(root,'upload-sessions')).dev)
    throw new Error('uploads and upload-sessions must share a filesystem for atomic rename');

  function areaDirectory(area:StorageArea) {
    requireArea(area);
    directory(root,false);
    const path=join(root,area);
    directory(path,false);
    return path;
  }
  function localPath(area:StorageArea,...segments:string[]) {
    requireSegments(segments);
    let path=areaDirectory(area);
    // Reject links and special files in existing components. The storage tree
    // must be operator-owned; this is not protection against concurrent OS-level mutation.
    for(let i=0;i<segments.length;i++){
      path=join(path,segments[i]);
      const stat=entry(path);
      if(stat && (!stat.isDirectory() && !(i===segments.length-1 && stat.isFile())))
        throw new Error('Unsafe storage path: '+path);
    }
    return path;
  }
  return {
    driver:'local',root,directory:areaDirectory,localPath,
    publicUrl:storagePublicUrl,
    localPathFromUrl(area,url){return localPath(area,...storageKeyFromUrl(area,url));},
    ensureDirectory(area,...segments){const path=localPath(area,...segments);directory(path,true);return path;},
    async write(area,segments,data,exclusive=false){
      const path=localPath(area,...segments);
      if(segments.length>1) directory(localPath(area,...segments.slice(0,-1)),true);
      await writeFile(path,data,{flag:exclusive?'wx':'w'});
    },
    async remove(area,segments){await rm(localPath(area,...segments),{force:true});},
    async move(from,source,to,destination){
      const src=localPath(from,...source),dst=localPath(to,...destination);
      if(!lstatSync(src).isFile()) throw new Error('Storage move requires a regular file');
      if(entry(dst)) throw new Error('Storage destination already exists');
      await rename(src,dst);
    }
  };
}

let storage: LocalStorageAdapter | undefined;
export function getLocalStorage() {
  storage??=createLocalStorage(readStorageConfig({MEDIA_STORAGE_ROOT:process.env.MEDIA_STORAGE_ROOT,MEDIA_STORAGE_DRIVER:process.env.MEDIA_STORAGE_DRIVER}));
  return storage;
}
