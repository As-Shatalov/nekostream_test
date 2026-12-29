import { z } from 'zod';

export const registrationSchema=z.object({
  email:z.string().email(),
  username:z.string().min(3).max(24).regex(/^[a-zA-Z0-9_]+$/, 'Логин: только латиница, цифры и _'),
  displayName:z.string().min(2).max(40),
  password:z.string().min(8).max(100)
});
export const loginSchema=z.object({email:z.string().email(),password:z.string().min(1)});
