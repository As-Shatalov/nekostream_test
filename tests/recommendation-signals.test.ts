import test from 'node:test';
import assert from 'node:assert/strict';
import {compareExtraSignals,diversifyTop,readExtraSignals,MAX_SIGNAL_TRAFFIC_ROWS,MAX_SIGNAL_COVERAGE_ROWS} from '../src/server/modules/analytics/recommendation-signals.ts';
import {openDatabase} from '../src/server/database/connection.ts';
import {initializeSchema} from '../src/server/database/migrations.ts';
import {reportPeriod} from '../src/server/modules/analytics/period.ts';
const at=Date.parse('2026-03-03T10:00:00Z'),stamp=new Date(at-2*86400000).toISOString();
test('CTR cannot reward poor watch quality or weak credit rate; missing data neutral',()=>{
  const target={traffic:{pairs:200,ctr:.8,creditRate:.3},coverage:{pairs:100,coverage:.8}};
  const reference={traffic:{pairs:1000,ctr:.2,creditRate:.2},coverage:{pairs:200,coverage:.5}};
  assert.equal(compareExtraSignals(target,reference,-.01,.25).ctr,0);
  assert.equal(compareExtraSignals({...target,traffic:{...target.traffic,creditRate:.1}},reference,.01,.25).ctr,0);
  const x=compareExtraSignals(target,reference,.01,.25);
  assert.ok(x.ctr>0&&x.ctr<=.05&&x.coverage>0&&x.coverage<=.05);
  assert.deepEqual(compareExtraSignals({},reference,1,.25),{ctr:0,coverage:0});
});
test('soft diversity preserves candidate set and does not displace distant alternatives',()=>{
  const input=[{id:'a',creator_id:'x',recommendation_score:1},{id:'b',creator_id:'x',recommendation_score:.99},{id:'c',creator_id:'x',recommendation_score:.98},{id:'d',creator_id:'y',recommendation_score:.97},{id:'e',creator_id:'z',recommendation_score:.1}];
  const result=diversifyTop(input,.05);
  assert.deepEqual(result.map(x=>x.id),['a','b','d','c','e']);
  assert.deepEqual(input.map(x=>x.id),['a','b','c','d','e']);
  assert.deepEqual(diversifyTop(input,.001),input);
});
test('snapshot signals deduplicate pairs, ignore immature/treatment traffic and invalid coverage, refuse budgets',()=>{
  const db=openDatabase(':memory:');try{
    initializeSchema(db);
    db.prepare('INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?,?)').run('owner','a@test','owner','owner','hash',stamp);
    db.prepare('INSERT INTO videos(id,creator_id,title,video_url,duration_seconds,published_at,created_at) VALUES (?,?,?,?,?,?,?)').run('v','owner','v','/uploads/v.mp4',100,stamp,stamp);
    const imp=db.prepare("INSERT INTO analytics_impressions(id,video_id,viewer_key,source,created_at,clicked_at,credited_at,experiment_arm) VALUES (?,'v',?,'recommended',?,?,?,?)");
    const view=db.prepare("INSERT INTO video_views(id,video_id,session_id,viewer_key,created_at,counted,counted_at,watch_seconds) VALUES (?,'v',?,?,?,1,?,50)");
    const cover=db.prepare("INSERT INTO video_view_coverage(view_id,duration_seconds,bins_json) VALUES (?,100,?)");
    const bins=JSON.stringify(Array.from({length:100},(_,i)=>i<50?1:0));
    db.exec('BEGIN');
    for(let i=0;i<100;i++){imp.run('i'+i,'viewer'+i,stamp,i<50?stamp:null,i<25?stamp:null,null);}
    imp.run('repeat','viewer0',stamp,stamp,stamp,null);imp.run('immature','late',new Date(at-1000).toISOString(),stamp,stamp,null);imp.run('treatment','test',stamp,stamp,stamp,'treatment');
    for(let i=0;i<20;i++){view.run('v'+i,'s'+i,'viewer'+i,stamp,stamp);cover.run('v'+i,bins);}
    view.run('bad','bad','bad',stamp,stamp);cover.run('bad','not json');
    view.run('wrong-type','wrong-type','bad-type',stamp,stamp);cover.run('wrong-type',JSON.stringify(Array(100).fill('1')));
    view.run('repeat-coverage','repeat-coverage','viewer0',stamp,stamp);cover.run('repeat-coverage',bins);
    db.exec('COMMIT');
    const period=reportPeriod(7,at);
    const read=()=>readExtraSignals(db,['v'],period,at);
    const first=read();
    assert.deepEqual(first.traffic.get('v'),{pairs:100,ctr:.5,creditRate:.25});
    assert.deepEqual(first.coverage.get('v'),{pairs:20,coverage:.5});
    db.exec('BEGIN');
    for(let i=0;i<MAX_SIGNAL_TRAFFIC_ROWS;i++)imp.run('bulk'+i,'b'+i,stamp,null,null,null);
    for(let i=0;i<MAX_SIGNAL_COVERAGE_ROWS;i++){view.run('bulk'+i,'bulk'+i,'b'+i,stamp,stamp);cover.run('bulk'+i,bins);}
    db.exec('COMMIT');
    const refused=read();assert.equal(refused.trafficBudget,true);assert.equal(refused.coverageBudget,true);
    assert.equal(refused.traffic.size,0);assert.equal(refused.coverage.size,0);
  }finally{db.close();}
});
