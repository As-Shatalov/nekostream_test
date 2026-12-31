import { cleanText } from '../../text.ts';
import { storageKeyFromUrl, type StorageAdapter } from '../../storage.ts';
import { looksLikeImageBuffer } from '../../file-signatures.ts';
import { withUploadSessionLock } from '../../upload-session-lock.ts';
import { projectAccount } from '../auth/service.ts';
import { PROFILE_IMAGE_BYTES, PROFILE_IMAGE_TYPES } from './validation.ts';
import type { ProfileInput, ProfileRepository } from './types.ts';

export function createProfileService({profiles,storage,uid,clock=Date.now}:{
  profiles:ProfileRepository;
  storage:Pick<StorageAdapter,'write'|'remove'|'publicUrl'>;
  uid:()=>string;
  clock?:()=>number;
}) {
  async function removeOldMedia(url:string,userId:string) {
    if(!url?.startsWith('/profile-media/'+userId+'/'))return;
    try {
      const key=storageKeyFromUrl('profile-media',url);
      if(key.length===2&&key[0]===userId)await storage.remove('profile-media',key);
    }catch{ /* Cleanup is best effort; never delete invalid legacy paths. */ }
  }
  return {
    async uploadImage(userId:string,kind:string,file?:{buffer:Buffer;mimetype:string}) {
      if(!['avatar','banner'].includes(kind))throw new Error('Неизвестный тип изображения профиля');
      if(!file?.buffer?.length)throw new Error('Выбери изображение');
      if(!PROFILE_IMAGE_TYPES.some(type=>type===file.mimetype))throw new Error('Изображение профиля должно быть JPEG, PNG или WebP');
      if(file.buffer.length>PROFILE_IMAGE_BYTES)throw new Error('Файл превышает допустимый размер для этого поля.');
      if(!looksLikeImageBuffer(file.buffer))throw new Error('Файл не похож на JPEG, PNG или WebP');
      const ext=file.mimetype==='image/png'?'.png':file.mimetype==='image/jpeg'?'.jpg':'.webp';
      const name=kind+'-'+clock()+'-'+uid()+ext;
      await storage.write('profile-media',[userId,name],file.buffer,true);
      return storage.publicUrl('profile-media',userId,name);
    },
    async update(userId:string,data:ProfileInput) {
      for(const value of [data.avatarUrl,data.bannerUrl])if(value&&!value.startsWith('/profile-media/')){
        const url=new URL(value);
        if(!['http:','https:'].includes(url.protocol))throw new Error('Некорректный адрес изображения профиля');
      }
      // Serialize profile writes/cleanup in this process without sharing
      // the namespace of an actual upload session.
      return withUploadSessionLock('profile:'+userId,async()=>{
        const {previous,account}=await profiles.update(userId,{
          display_name:cleanText(data.displayName,40),bio:cleanText(data.bio,500),
          avatar_url:data.avatarUrl,banner_url:data.bannerUrl,comment_name_mode:data.commentNameMode
        });
        if(previous&&account) {
          const retained=new Set([account.avatar_url,account.banner_url]);
          for(const url of new Set([previous.avatar_url,previous.banner_url]))
            if(url&&!retained.has(url))await removeOldMedia(url,userId);
        }
        return account?projectAccount(account):null;
      });
    }
  };
}
