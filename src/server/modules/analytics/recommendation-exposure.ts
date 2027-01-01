import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import type {RegionCode} from '../../region-policy.ts';

export const EXPOSURE_TTL_MS=15*60_000;
export type ExperimentArm='control'|'treatment';
export type Exposure={experiment:string;arm:ExperimentArm;exposureId:string};
export function experimentFingerprint(config:unknown){
  return createHash('sha256').update(JSON.stringify(config)).digest('hex').slice(0,32);
}
/** Process-local signing key: old unsubmitted exposures expire on restart.
 * Token is bound to the exact account, video, instance region and source.
 * No account ID is exposed in the token; no server-side token registry. */
export function createExposureSigner(key=randomBytes(32)){
  function mac(body:string,accountId:string,videoId:string,region:RegionCode){
    return createHmac('sha256',key).update(JSON.stringify(['recommended',body,accountId,videoId,region])).digest('base64url');
  }
  return {
    issue(experiment:string,arm:ExperimentArm,accountId:string,videoId:string,region:RegionCode,at:number){
      const body=[experiment,arm==='control'?'c':'t',at.toString(36),randomBytes(12).toString('base64url')].join('.');
      return body+'.'+mac(body,accountId,videoId,region);
    },
    verify(token:string,accountId:string,videoId:string,region:RegionCode,at:number):Exposure|null{
      if(token.length>160)return null;
      const match=/^([a-f0-9]{32})\.([ct])\.([a-z0-9]{1,12})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{43})$/.exec(token);
      if(!match)return null;
      const [,experiment,arm,time,nonce,signature]=match;
      const issued=parseInt(time,36);
      if(!Number.isSafeInteger(issued)||issued>at||at-issued>=EXPOSURE_TTL_MS)return null;
      const expected=mac([experiment,arm,time,nonce].join('.'),accountId,videoId,region);
      if(!timingSafeEqual(Buffer.from(signature),Buffer.from(expected)))return null;
      return {experiment,arm:arm==='c'?'control':'treatment',exposureId:signature};
    }
  };
}
