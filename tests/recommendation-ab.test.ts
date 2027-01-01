import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {createExposureSigner,experimentFingerprint,EXPOSURE_TTL_MS} from '../src/server/modules/analytics/recommendation-exposure.ts';
import {createTrafficCollector,attributeCreditedView} from '../src/server/modules/analytics/traffic.ts';
import {readRecommendationAB} from '../src/server/modules/analytics/recommendation-ab-report.ts';
import type {TrafficEvent} from '../src/shared/traffic.ts';

const at=Date.parse('2026-03-01T10:00:00.000Z'),stamp=new Date(at).toISOString();
const config={enabled:true,region:'EU' as const};
const experiment=experimentFingerprint(['watch-quality-v1',1]);
test('signed exposure binds group, account, video, region, nonce and time',()=>{
  const signer=createExposureSigner(),token=signer.issue(experiment,'control','a','v','EU',at);
  assert.equal(signer.verify(token,'a','v','EU',at)?.arm,'control');
  assert.equal(signer.verify(token.replace('.c.','.t.'),'a','v','EU',at),null);
  assert.equal(signer.verify(token,'b','v','EU',at),null);
  assert.equal(signer.verify(token,'a','w','EU',at),null);
  assert.equal(signer.verify(token,'a','v','RU',at),null);
  assert.equal(signer.verify(token,'a','v','EU',at+EXPOSURE_TTL_MS),null);
  assert.equal(createExposureSigner().verify(token,'a','v','EU',at),null);
});
function fixture(){
  const db=openDatabase(':memory:');initializeSchema(db);
  db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run('owner','owner@example.test','owner','owner','hash',stamp);
  db.prepare("INSERT INTO videos(id,creator_id,title,video_url,visibility,status,duration_seconds,published_at,created_at) VALUES (?,?,?,?,'public','published',100,?,?)").run('v','owner','v','/uploads/v.mp4',stamp,stamp);
  const signer=createExposureSigner(),collector=createTrafficCollector(db,config,()=>at,signer);
  function event(account:string,arm:'control'|'treatment',key=experiment):TrafficEvent{
    return {id:randomUUID(),videoId:'v',source:'recommended',kind:'impression',exposure:signer.issue(key,arm,account,'v','EU',at)};
  }
  return {db,collector,event};
}
test('collector ignores forged attribution and deduplicates replayed signed exposure',()=>{
  const f=fixture();try{
    const e=f.event('a','treatment');
    f.collector.record([e,{...e,id:randomUUID()}],'viewer-a','a');
    f.collector.record([{...e,id:randomUUID()}],'viewer-b','b');
    f.collector.record([{...e,id:randomUUID(),source:'search'}],'viewer-a','a');
    assert.equal(f.db.prepare('SELECT COUNT(*) c FROM analytics_impressions').get()?.c,3);
    assert.equal(f.db.prepare("SELECT COUNT(*) c FROM analytics_impressions WHERE experiment_arm='treatment'").get()?.c,1);
    f.collector.record([{...e,kind:'click'}],'viewer-a','a');
    assert.equal(f.db.prepare('SELECT clicked_at FROM analytics_impressions WHERE id=?').get(e.id)?.clicked_at,stamp);
  }finally{f.db.close();}
});
test('report keeps configurations separate, excludes immature cohorts, computes bounded observed metrics',()=>{
  const f=fixture();try{
    for(const arm of ['control','treatment'] as const){
      for(let i=0;i<100;i++){
        const account=arm+i%20,e=f.event(account,arm);
        f.collector.record([e],'key-'+account,account);
        if(i<(arm==='control'?20:30)){
          f.collector.record([{...e,kind:'click'}],'key-'+account,account);
          const id=arm+'-view-'+i;
          f.db.prepare('INSERT INTO video_views(id,video_id,session_id,viewer_key,created_at,counted,counted_at,watch_seconds) VALUES (?,?,?,?,?,1,?,?)').run(id,'v',id,'key-'+account,stamp,stamp,arm==='control'?10:20);
          attributeCreditedView(f.db,e.id,'v','key-'+account,id,stamp);
        }
      }
    }
    const other=f.event('a','control',experimentFingerprint(['other']));
    f.collector.record([other],'key-a','a');
    assert.equal(readRecommendationAB(f.db,7,at+1000).experiments.length,0);
    const report=readRecommendationAB(f.db,7,at+25*3600000);
    const exp=report.experiments.find(e=>e.key===experiment)!;
    assert.equal(report.experiments.length,2);assert.equal(exp.ready,true);
    assert.equal(exp.ctrDelta,10);assert.equal(exp.creditRateDelta,10);
    assert.equal(exp.control.meanWatchSeconds,10);assert.equal(exp.treatment.meanWatchSeconds,20);
    assert.equal(report.experiments.find(e=>e.key!==experiment)?.ctrDelta,null);
    assert.equal(readRecommendationAB(f.db,7,at+25*3600000,100).available,false);
    assert.ok(!JSON.stringify(report).includes('key-control'));
  }finally{f.db.close();}
});
