/** Full account row from the current SQLite schema, including regional metadata. */
export type AccountRow = {
  id:string; email:string; username:string; display_name:string; password_hash:string;
  avatar_url:string; banner_url:string; bio:string; comment_name_mode:'display_name'|'username';
  role:'user'|'moderator'|'admin'; suspended_until:string|null; banned_at:string|null; created_at:string;
  home_region:string; region_source:string; account_storage_zone:string;
};
export type PublicAccount = Omit<AccountRow,'password_hash'>;
export type NewAccount = Pick<AccountRow,'id'|'email'|'username'|'display_name'|'password_hash'|'created_at'>;
export interface AccountRepository {
  findById(id:string):Promise<AccountRow|null>;
  findByEmail(email:string):Promise<AccountRow|null>;
  insert(account:NewAccount):Promise<void>;
}
export type Registration = {email:string;username:string;displayName:string;password:string};
export type Credentials = Pick<Registration,'email'|'password'>;
