import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_RECOMMENDATIONS, effectiveAccountRegion, evaluateRegionMode,
  inheritedRecommendations, phoneRegionHint, verifiedPhoneCountryHint, scoreRecommendation,
  validateRecommendationOverride
} from '../src/server/region-policy.ts';
import {
  ensureRegionSchema, listRegionPolicies, listVideoRegionRules,
  recommendationSettingsForRegion, updateRegionPolicy, updateVideoRegionRule
} from '../src/server/region-store.ts';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE users (id TEXT PRIMARY KEY);
    CREATE TABLE videos (id TEXT PRIMARY KEY);
    INSERT INTO users VALUES ('u1');
    INSERT INTO videos VALUES ('v1');
  `);
  ensureRegionSchema(db);
  return db;
}

test('migration creates four regions without moving legacy data', () => {
  const db = fixture();
  try {
    assert.deepEqual(listRegionPolicies(db).map(region => region.code), ['GLOBAL','EU','RU','OTHER']);
    assert.ok(listRegionPolicies(db).every(region => region.serviceMode === 'active'));
    const user = db.prepare('SELECT home_region,region_source,account_storage_zone FROM users WHERE id=?').get('u1') as any;
    const video = db.prepare('SELECT origin_region,media_storage_zone FROM videos WHERE id=?').get('v1') as any;
    assert.deepEqual([user.home_region,user.region_source,user.account_storage_zone], ['UNASSIGNED','unverified','legacy']);
    assert.deepEqual([video.origin_region,video.media_storage_zone], ['UNASSIGNED','legacy']);
    assert.equal(listRegionPolicies(db)[0].cdnTarget,'not_provisioned');
  } finally { db.close(); }
});

test('migration is idempotent and preserves previously edited region policies', () => {
  const db = fixture();
  try {
    updateRegionPolicy(db, 'EU', { serviceMode:'read_only', recommendationOverride:{ affinityBonus: 2 }}, 'admin');
    ensureRegionSchema(db);
    const all=listRegionPolicies(db);
    assert.equal(all.length,4);
    assert.equal(all.find(x=>x.code==='EU')?.serviceMode,'read_only');
    assert.equal(all.find(x=>x.code==='EU')?.recommendationOverride.affinityBonus,2);
  } finally { db.close(); }
});

test('legacy recommendation score is unchanged with no overrides', () => {
  const db = fixture();
  try {
    const v = { published_at:'2026-01-01T00:00:00.000Z', views:234, likes:20, favorites_count:5, comments_count:4, category:'Art', creator_id:'u1' };
    const at = Date.parse('2026-01-02T03:00:00.000Z');
    const affinities = new Set(['Art']), followed = new Set(['u1']);
    const old = Math.exp(-27 / 96)*2.2 + Math.log10(234+10)/3 + (20+5*1.4+4*1.8)/Math.max(100,234) + 0.9 + 1.4;
    assert.equal(scoreRecommendation(v,affinities,followed,recommendationSettingsForRegion(db,'GLOBAL'),at),old);
    assert.deepEqual(recommendationSettingsForRegion(db,'EU'), DEFAULT_RECOMMENDATIONS);
  } finally { db.close(); }
});

test('regional weights inherit GLOBAL settings and override only chosen fields', () => {
  const db = fixture();
  try {
    updateRegionPolicy(db,'GLOBAL',{recommendationOverride:{recencyFactor:3, followBonus:2}},'admin');
    updateRegionPolicy(db,'EU',{recommendationOverride:{followBonus:4}},'admin');
    const eu=recommendationSettingsForRegion(db,'EU'), ru=recommendationSettingsForRegion(db,'RU');
    assert.equal(eu.recencyFactor,3);
    assert.equal(eu.followBonus,4);
    assert.equal(ru.followBonus,2);
    assert.equal(ru.affinityBonus,0.9);
  } finally { db.close(); }
});

test('regional recommendation overrides reject nonsense, unknown keys and unsafe values', () => {
  assert.throws(()=>validateRecommendationOverride({ recencyHours: 0 }),/Invalid recommendation/);
  assert.throws(()=>validateRecommendationOverride({ recencyFactor:-1 }),/Invalid recommendation/);
  assert.throws(()=>validateRecommendationOverride({ popularityDivisor: 0 }),/Invalid recommendation/);
  assert.throws(()=>validateRecommendationOverride({ affinityBonus: Number.POSITIVE_INFINITY }),/Invalid recommendation/);
  assert.throws(()=>validateRecommendationOverride({ __protoTest: 3 }),/Unknown recommendation/);
  assert.throws(()=>validateRecommendationOverride(null),/must be an object/);
  assert.deepEqual(validateRecommendationOverride({}),{});
  assert.equal(inheritedRecommendations({},{}).recencyHours,96);
});

test('unverified phone and legacy user never change region selection', () => {
  assert.equal(effectiveAccountRegion({home_region:'EU',region_source:'unverified'}),'GLOBAL');
  assert.equal(effectiveAccountRegion({home_region:'RU',region_source:'legacy'}),'GLOBAL');
  assert.equal(effectiveAccountRegion(null),'GLOBAL');
  assert.equal(effectiveAccountRegion({home_region:'EU',region_source:'verified_phone'}),'EU');
  assert.equal(effectiveAccountRegion({home_region:'RU',region_source:'manual_review'}),'RU');
  assert.equal(effectiveAccountRegion({home_region:'NOT_A_REGION',region_source:'verified_phone'}),'GLOBAL');
});

test('phone prefixes are only unverified hints; +7 and +1 are ambiguous', () => {
  assert.deepEqual(phoneRegionHint('+79991234567'), {suggestedRegion:'UNASSIGNED',numberingCode:'7',ambiguous:true,verified:false});
  assert.deepEqual(phoneRegionHint('+77001234567'), {suggestedRegion:'UNASSIGNED',numberingCode:'7',ambiguous:true,verified:false});
  assert.deepEqual(phoneRegionHint('+12025550123'), {suggestedRegion:'UNASSIGNED',numberingCode:'1',ambiguous:true,verified:false});
  assert.equal(phoneRegionHint('+4915112345678').suggestedRegion,'EU');
  assert.equal(phoneRegionHint('+33123456789').suggestedRegion,'EU');
  assert.equal(phoneRegionHint('+447911123456').suggestedRegion,'OTHER');
  assert.equal(phoneRegionHint('+81234567890').suggestedRegion,'OTHER');
  assert.equal(phoneRegionHint('89991234567').suggestedRegion,'UNASSIGNED');
  assert.equal(phoneRegionHint('+999123').suggestedRegion,'UNASSIGNED');
});

test('verified full-number country hint can distinguish RU from KZ, without inferring residence', () => {
  assert.equal(verifiedPhoneCountryHint('RU', true), 'RU');
  assert.equal(verifiedPhoneCountryHint('KZ', true), 'OTHER');
  assert.equal(verifiedPhoneCountryHint('DE', true), 'EU');
  assert.equal(verifiedPhoneCountryHint('FR', true), 'EU');
  assert.equal(verifiedPhoneCountryHint('GB', true), 'OTHER');
  assert.equal(verifiedPhoneCountryHint('RU', false), 'UNASSIGNED');
  assert.equal(verifiedPhoneCountryHint('ZZ', true), 'UNASSIGNED');
});

test('service modes can be represented without immediately enforcing region shutdown', () => {
  assert.equal(evaluateRegionMode('active','POST'),'allow');
  assert.equal(evaluateRegionMode('read_only','GET'),'allow');
  assert.equal(evaluateRegionMode('read_only','POST'),'read_only');
  assert.equal(evaluateRegionMode('disabled','GET'),'disabled');
  assert.equal(evaluateRegionMode('disabled','POST'),'disabled');
});

test('video region rules can be stored, replaced and reset safely', () => {
  const db=fixture();
  try {
    assert.ok(listVideoRegionRules(db,'v1').every(rule=>rule.mode==='inherit'));
    updateVideoRegionRule(db,'v1','EU','hidden','regional catalog','admin');
    assert.equal(listVideoRegionRules(db,'v1').find(rule=>rule.code==='EU')?.mode,'hidden');
    updateVideoRegionRule(db,'v1','EU','blocked','reason','admin');
    assert.equal(listVideoRegionRules(db,'v1').find(rule=>rule.code==='EU')?.mode,'blocked');
    updateVideoRegionRule(db,'v1','EU','inherit','','admin');
    assert.equal(listVideoRegionRules(db,'v1').find(rule=>rule.code==='EU')?.mode,'inherit');
    assert.equal((db.prepare('SELECT COUNT(*) n FROM video_region_rules').get() as any).n,0);
  } finally {db.close();}
});

test('video region rules cannot refer to non-existing videos', () => {
  const db=fixture();
  try {
    assert.throws(()=>updateVideoRegionRule(db,'no-video','EU','blocked','','admin'),/Video not found/);
  } finally {db.close();}
});

test('different region rules are independent for the same video', () => {
  const db=fixture();
  try {
    updateVideoRegionRule(db,'v1','EU','blocked','','admin');
    updateVideoRegionRule(db,'v1','RU','hidden','','admin');
    const rules=listVideoRegionRules(db,'v1');
    assert.equal(rules.find(x=>x.code==='EU')?.mode,'blocked');
    assert.equal(rules.find(x=>x.code==='RU')?.mode,'hidden');
    assert.equal(rules.find(x=>x.code==='OTHER')?.mode,'inherit');
  } finally {db.close();}
});
