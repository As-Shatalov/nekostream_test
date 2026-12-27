import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureRegionSchema, updateRegionPolicy, updateVideoRegionRule } from '../src/server/region-store.ts';
import { resolveRegionContext, evaluateRegionalAccess, readDiscoveryConfig, resolveInstanceRegionContext, discoveryVideoPredicate } from '../src/server/region-router.ts';

test('phone region is independent from trusted access region', () => {
  const account = {home_region:'RU',region_source:'verified_phone'};
  assert.deepEqual(resolveRegionContext(account), {recommendationRegion:'RU',accessRegion:'GLOBAL',accessSource:'unknown'});
  assert.equal(resolveRegionContext(account,'EU').accessRegion,'EU');
  assert.equal(resolveRegionContext(null,'invalid').accessRegion,'GLOBAL');
});
function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE videos(id TEXT PRIMARY KEY); INSERT INTO videos VALUES ('v')");
  ensureRegionSchema(db);
  return db;
}
test('global shutdown cannot be overridden locally', () => {
  const db=fixture();
  try {
    updateRegionPolicy(db,'GLOBAL',{serviceMode:'disabled'},'admin');
    assert.equal(evaluateRegionalAccess(db,resolveRegionContext(null,'EU'),'GET').serviceDecision,'disabled');
  } finally {db.close();}
});
test('read only allows reads but denies writes in decision engine', () => {
  const db=fixture();
  try {
    updateRegionPolicy(db,'EU',{serviceMode:'read_only'},'admin');
    const ctx=resolveRegionContext(null,'EU');
    assert.equal(evaluateRegionalAccess(db,ctx,'GET').serviceDecision,'allow');
    assert.equal(evaluateRegionalAccess(db,ctx,'POST').serviceDecision,'read_only');
    assert.equal(evaluateRegionalAccess(db,resolveRegionContext(null,'RU'),'POST').serviceDecision,'allow');
  } finally {db.close();}
});
test('hidden excludes discovery, blocked excludes playback, global wins', () => {
  const db=fixture();
  try {
    const ctx=resolveRegionContext(null,'EU');
    updateVideoRegionRule(db,'v','EU','hidden','','admin');
    let d=evaluateRegionalAccess(db,ctx,'GET','v');
    assert.equal(d.discoverable,false);
    assert.equal(d.playable,true);
    updateVideoRegionRule(db,'v','GLOBAL','blocked','','admin');
    d=evaluateRegionalAccess(db,ctx,'GET','v');
    assert.equal(d.playable,false);
    assert.equal(d.storageRoutingActive,false);
  } finally {db.close();}
});

test('discovery configuration defaults off and rejects invalid settings', () => {
  assert.deepEqual(readDiscoveryConfig({}),{enabled:false,region:'GLOBAL'});
  assert.equal(discoveryVideoPredicate(readDiscoveryConfig({})),'1=1');
  assert.throws(()=>readDiscoveryConfig({REGION_DISCOVERY_FILTER:'yes'}));
  assert.throws(()=>readDiscoveryConfig({REGION_INSTANCE_CODE:"EU'); DROP TABLE videos;--"}));
});

test('instance region never changes the account recommendation region', () => {
  const account={home_region:'RU',region_source:'verified_phone'};
  const config=readDiscoveryConfig({REGION_DISCOVERY_FILTER:'true',REGION_INSTANCE_CODE:'EU'});
  assert.deepEqual(resolveInstanceRegionContext(account,config),{
    recommendationRegion:'RU',accessRegion:'EU',accessSource:'configured_instance'
  });
  assert.equal(resolveInstanceRegionContext(account,{...config,enabled:false}).accessRegion,'GLOBAL');
});

test('SQL discovery restriction applies before LIMIT and preserves other regions', () => {
  const db=fixture();
  try {
    db.exec("INSERT INTO videos(id) VALUES ('w'),('x'),('y')");
    updateVideoRegionRule(db,'v','EU','hidden','','admin');
    updateVideoRegionRule(db,'w','GLOBAL','blocked','','admin');
    updateVideoRegionRule(db,'x','RU','blocked','','admin');
    const ids=(region:'EU'|'RU'|'GLOBAL',enabled=true)=>db.prepare(
      `SELECT v.id FROM videos v WHERE (${discoveryVideoPredicate({enabled,region})}) ORDER BY v.id LIMIT 2`
    ).all().map(row=>row.id);
    assert.deepEqual(ids('EU'),['x','y']);
    assert.deepEqual(ids('RU'),['v','y']);
    assert.deepEqual(ids('GLOBAL'),['v','x']);
    assert.deepEqual(ids('EU',false),['v','w']);
  } finally {db.close();}
});

test('discovery SQL agrees with content policy engine for each region', () => {
  const db=fixture();
  try {
    db.exec("INSERT INTO videos(id) VALUES ('w'),('x')");
    updateVideoRegionRule(db,'v','GLOBAL','hidden','','admin');
    updateVideoRegionRule(db,'w','EU','blocked','','admin');
    for (const region of ['GLOBAL','EU','RU','OTHER'] as const) {
      const config={enabled:true,region};
      const ctx=resolveInstanceRegionContext(null,config);
      const actual=db.prepare(`SELECT v.id FROM videos v WHERE ${discoveryVideoPredicate(config)} ORDER BY v.id`).all().map(row=>row.id);
      assert.deepEqual(actual,['v','w','x'].filter(id=>evaluateRegionalAccess(db,ctx,'GET',id).discoverable));
    }
  } finally {db.close();}
});
