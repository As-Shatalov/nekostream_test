import bcrypt from 'bcryptjs';
import { cleanText } from '../../text.ts';
import type { AccountRepository, AccountRow, PublicAccount, Registration, Credentials } from './types.ts';

export class AccountAuthError extends Error {
  constructor(public readonly status:401|403,message:string) {super(message);}
}
export function projectAccount(row:AccountRow):PublicAccount {
  // Retain the previous response shape (including any legacy columns).
  const {password_hash,...safe}=row;
  return safe;
}
export function createAccountService({accounts,now,uid}:{accounts:AccountRepository;now:()=>string;uid:()=>string}) {
  return {
    async register(data:Registration) {
      const id=uid();
      const password_hash=await bcrypt.hash(data.password,12);
      await accounts.insert({id,email:data.email.toLowerCase(),username:data.username.toLowerCase(),
        display_name:cleanText(data.displayName,40),password_hash,created_at:now()});
      const row=await accounts.findById(id);
      if(!row) throw new Error('Созданный аккаунт не найден');
      return projectAccount(row);
    },
    async login(data:Credentials) {
      const row=await accounts.findByEmail(data.email.toLowerCase());
      if(!row || !(await bcrypt.compare(data.password,row.password_hash)))
        throw new AccountAuthError(401,'Неверная почта или пароль');
      if(row.banned_at) throw new AccountAuthError(403,'Аккаунт заблокирован');
      return projectAccount(row);
    },
    async sessionAccount(id:string) {
      const row=await accounts.findById(id);
      return row ? projectAccount(row) : null;
    }
  };
}
