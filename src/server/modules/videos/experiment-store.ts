import type {DatabaseSync} from 'node:sqlite';
import {inTransaction} from '../../database/transaction.ts';
import {REGION_CODES,type RegionCode} from '../../region-policy.ts';
import {defaultExperimentPolicy,experimentSettingsSchema,resolveExperimentPolicy,type ExperimentPolicy,type ExperimentSettings} from './experiment-policy.ts';
export function ensureExperimentSchema(db:DatabaseSync){
  db.exec(`CREATE TABLE IF NOT EXISTS recommendation_experiments(
    region TEXT PRIMARY KEY REFERENCES region_policies(code),
    settings_json TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0), updated_at TEXT NOT NULL
  )`);
}
export class ExperimentConflict extends Error{}
export function createExperimentStore(db:DatabaseSync,audit:(actor:string,action:string,targetType:string,targetId:string,metadata:unknown)=>void,now=()=>new Date().toISOString()){
  const readPolicy=db.prepare('SELECT settings_json,revision,updated_at FROM recommendation_experiments WHERE region=?');
  function read(region:RegionCode):ExperimentPolicy{
    const row=readPolicy.get(region);
    if(!row)return defaultExperimentPolicy(region);
    const settings=experimentSettingsSchema.parse(JSON.parse(String(row.settings_json)));
    if(region==='GLOBAL'&&settings.mode==='inherit')throw new Error('Invalid GLOBAL experiment mode');
    return {...settings,region,revision:Number(row.revision),updatedAt:String(row.updated_at)};
  }
  function list(){
    const global=read('GLOBAL');
    return REGION_CODES.map(region=>{const policy=region==='GLOBAL'?global:read(region);return {policy,effective:resolveExperimentPolicy(global,policy)};});
  }
  return {
    list(){return inTransaction(db,'read',list);},
    effective(region:RegionCode){return inTransaction(db,'read',()=>resolveExperimentPolicy(read('GLOBAL'),read(region)));},
    update(region:RegionCode,revision:number,input:ExperimentSettings,actor:string){
      const settings=experimentSettingsSchema.parse(input);
      if(region==='GLOBAL'&&settings.mode==='inherit')throw new Error('GLOBAL cannot inherit');
      return inTransaction(db,'write',()=>{
        const before=read(region);
        if(before.revision!==revision)throw new ExperimentConflict('Настройки изменились. Обновите страницу перед сохранением.');
        const updatedAt=now();
        db.prepare(`INSERT INTO recommendation_experiments(region,settings_json,revision,updated_at) VALUES (?,?,?,?)
          ON CONFLICT(region) DO UPDATE SET settings_json=excluded.settings_json,revision=excluded.revision,updated_at=excluded.updated_at`).run(region,JSON.stringify(settings),revision+1,updatedAt);
        audit(actor,'admin.recommendation.experiment','region',region,{before,after:{...settings,revision:revision+1,updatedAt}});
        return list();
      });
    }
  };
}
