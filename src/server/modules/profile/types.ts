import type { AccountRow } from '../auth/types.ts';

export type ProfileInput = {
  displayName:string;
  bio:string;
  avatarUrl:string;
  bannerUrl:string;
  commentNameMode:AccountRow['comment_name_mode'];
};
export type ProfileFields = Pick<AccountRow,'display_name'|'bio'|'avatar_url'|'banner_url'|'comment_name_mode'>;
export type ProfileImages = Pick<AccountRow,'avatar_url'|'banner_url'>;
export interface ProfileRepository {
  update(userId:string,fields:ProfileFields):Promise<{previous:ProfileImages|null;account:AccountRow|null}>;
}
