import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';
import { fail } from '../../http/helpers.ts';
import { AccountAuthError } from './service.ts';
import { registrationSchema, loginSchema } from './validation.ts';

export function registerAuthRoutes(app:Express,deps:Pick<RouteDependencies,'accountService'|'optionalUser'|'signUser'|'setAuthCookie'|'authLimit'>) {
  const {accountService,optionalUser,signUser,setAuthCookie,authLimit}=deps;
  app.post('/api/auth/register',authLimit,async(req,res)=>{
    try {
      const user=await accountService.register(registrationSchema.parse(req.body));
      setAuthCookie(res,await signUser(user.id));
      res.status(201).json({user});
    } catch(error) {
      fail(res,error,String(error).includes('UNIQUE')?409:400);
    }
  });
  app.post('/api/auth/login',authLimit,async(req,res)=>{
    try {
      const user=await accountService.login(loginSchema.parse(req.body));
      setAuthCookie(res,await signUser(user.id));
      res.json({user});
    } catch(error) {
      fail(res,error,error instanceof AccountAuthError?error.status:400);
    }
  });
  app.post('/api/auth/logout',(_req,res)=>{
    res.clearCookie('nekostream_token',{path:'/'});
    res.json({ok:true});
  });
  app.get('/api/auth/me',async(req,res)=>res.json({user:await optionalUser(req)}));
}
