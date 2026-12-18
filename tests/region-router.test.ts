import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureRegionSchema, updateRegionPolicy, updateVideoRegionRule } from '../src/server/region-store.ts';
import { resolveRegionContext, evaluateRegionalAccess } from '../src/server/region-router.ts';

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
