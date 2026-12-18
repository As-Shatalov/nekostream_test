import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createPhoneRegionService, ensurePhoneRegionSchema, PhoneIdentityError } from '../src/server/phone-identity.ts';
import { phoneProviderConfigured, validE164, type PhoneVerificationProvider } from '../src/server/phone-provider.ts';

const SECRET = 'local-test-phone-fingerprint-secret-48bytes-of-randomish-text';

function makeFixture(providerEnabled = true) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      home_region TEXT NOT NULL DEFAULT 'UNASSIGNED',
      region_source TEXT NOT NULL DEFAULT 'unverified',
      account_storage_zone TEXT NOT NULL DEFAULT 'legacy'
    );
    INSERT INTO users (id) VALUES ('alice'),('bob');
  `);
  ensurePhoneRegionSchema(db);
  let currentTime = Date.parse('2026-12-16T00:00:00.000Z');
  const sent: string[] = [];
  const checked: Array<{phone:string;code:string}> = [];
  const codes = new Map<string,string>();
  const countryFor = (number: string) => {
    if (number.startsWith('+7701')) return 'KZ';
    if (number.startsWith('+7')) return 'RU';
    if (number.startsWith('+49')) return 'DE';
    if (number.startsWith('+44')) return 'GB';
    return 'US';
  };
  const provider: PhoneVerificationProvider = {
    async lookup(phone) {
      if (!validE164(phone)) throw new Error('test invalid');
      return { e164: phone, countryIso2: countryFor(phone) };
    },
    async start(phone) { sent.push(phone); codes.set(phone,'123456'); },
    async check(phone, code) { checked.push({phone,code}); return codes.get(phone) === code; }
  };
  const service = createPhoneRegionService({
    db, provider:providerEnabled?provider:null,
    fingerprintSecret:providerEnabled?SECRET:undefined,
    nowMs:()=>currentTime
  });
  return { db, service, sent, checked,
    advance(ms:number){currentTime += ms;},
    close(){db.close();}
  };
}

async function rejectsCode(work: Promise<unknown>, status: number) {
  await assert.rejects(work,(e: unknown)=>{
    assert.ok(e instanceof PhoneIdentityError);
    assert.equal(e.status,status);
    return true;
  });
}

test('phone functionality stays disabled unless the provider and fingerprint secret are configured',async()=>{
  const f=makeFixture(false);
  try{
    assert.equal(f.service.status('alice').phoneVerificationAvailable,false);
    await rejectsCode(f.service.start('alice','+79991234567'),503);
    assert.equal((f.db.prepare('SELECT COUNT(*) c FROM phone_otp_events').get() as any).c,0);
  }finally{f.close();}
});

test('Twilio credentials require complete configuration and a strong separate HMAC key',()=>{
  const fake={
    TWILIO_ACCOUNT_SID:'AC'+'a'.repeat(32),
    TWILIO_AUTH_TOKEN:'an-auth-token',
    TWILIO_VERIFY_SERVICE_SID:'VA'+'b'.repeat(32),
    PHONE_HASH_SECRET:SECRET
  };
  assert.equal(phoneProviderConfigured({}),false);
  assert.equal(phoneProviderConfigured({...fake,PHONE_HASH_SECRET:'short'}),false);
  assert.equal(phoneProviderConfigured({...fake,TWILIO_VERIFY_SERVICE_SID:undefined}),false);
  assert.equal(phoneProviderConfigured(fake),true);
});

test('E.164 validation rejects national numbers, extensions and formatting',()=>{
  assert.equal(validE164('+79991234567'),true);
  assert.equal(validE164('+77011234567'),true);
  assert.equal(validE164('89991234567'),false);
  assert.equal(validE164('+7 (999) 1234567'),false);
  assert.equal(validE164('+79991234567x1'),false);
});

test('verification can assign RU for a full +7 Russian number; a wrong code never does',async()=>{
  const f=makeFixture();
  try{
    const before=f.service.status('alice');
    assert.equal(before.homeRegion,'UNASSIGNED');
    assert.equal(before.regionSource,'unverified');
    const sent=await f.service.start('alice','+79991234567');
    assert.equal(sent.sent,true);assert.equal(sent.phoneLast4,'4567');
    assert.equal(f.service.status('alice').phoneVerified,false);
    await rejectsCode(f.service.confirm('alice','+79991234567','999999'),400);
    assert.equal(f.service.status('alice').homeRegion,'UNASSIGNED');
    const profile=await f.service.confirm('alice','+79991234567','123456');
    assert.equal(profile.phoneVerified,true);
    assert.equal(profile.phoneCountryIso2,'RU');
    assert.equal(profile.homeRegion,'RU');
    assert.equal(profile.regionSource,'verified_phone');
    assert.equal(profile.accountStorageZone,'legacy');
    assert.equal((f.db.prepare('SELECT COUNT(*) c FROM pending_phone_verifications').get() as any).c,0);
  }finally{f.close();}
});

test('full +7 Kazakhstan number goes to OTHER and does not change physical storage',async()=>{
  const f=makeFixture();
  try{
    await f.service.start('alice','+77011234567');
    const profile=await f.service.confirm('alice','+77011234567','123456');
    assert.equal(profile.phoneCountryIso2,'KZ');
    assert.equal(profile.homeRegion,'OTHER');
    assert.equal(profile.accountStorageZone,'legacy');
  }finally{f.close();}
});

test('EU number maps to EU; replacement can change home region only after verifying new number',async()=>{
  const f=makeFixture();
  try{
    await f.service.start('alice','+4915112345678');
    assert.equal((await f.service.confirm('alice','+4915112345678','123456')).homeRegion,'EU');
    f.advance(61_000);
    await f.service.start('alice','+79991234567');
    assert.equal(f.service.status('alice').homeRegion,'EU');
    assert.equal((await f.service.confirm('alice','+79991234567','123456')).homeRegion,'RU');
  }finally{f.close();}
});

test('an OTP for one number never confirms another number',async()=>{
  const f=makeFixture();
  try{
    await f.service.start('alice','+79991234567');
    await rejectsCode(f.service.confirm('alice','+77011234567','123456'),400);
    assert.equal(f.checked.length,0);
    assert.equal(f.service.status('alice').phoneVerified,false);
  }finally{f.close();}
});

test('expired OTP is rejected without checking provider',async()=>{
  const f=makeFixture();
  try{
    await f.service.start('alice','+79991234567');
    f.advance(10*60_000+1);
    await rejectsCode(f.service.confirm('alice','+79991234567','123456'),410);
    assert.equal(f.checked.length,0);
  }finally{f.close();}
});

test('too many wrong codes are refused even if the next code is right',async()=>{
  const f=makeFixture();
  try{
    await f.service.start('alice','+79991234567');
    for(let i=0;i<5;i++)await rejectsCode(f.service.confirm('alice','+79991234567','000000'),400);
    await rejectsCode(f.service.confirm('alice','+79991234567','123456'),429);
    assert.equal(f.service.status('alice').phoneVerified,false);
  }finally{f.close();}
});

test('repeated SMS requests hit cooldown and hourly limits',async()=>{
  const f=makeFixture();
  try{
    await f.service.start('alice','+79991234567');
    await rejectsCode(f.service.start('alice','+79991234567'),429);
    f.advance(61_000);
    await f.service.start('alice','+79991234567');
    f.advance(61_000);
    await f.service.start('alice','+79991234567');
    f.advance(61_000);
    await f.service.start('alice','+79991234567');
    f.advance(61_000);
    await rejectsCode(f.service.start('alice','+79991234567'),429); // shared phone per hour
    assert.equal(f.sent.length,4);
  }finally{f.close();}
});

test('a verified number is unique across users',async()=>{
  const f=makeFixture();
  try{
    await f.service.start('alice','+79991234567');
    await f.service.confirm('alice','+79991234567','123456');
    await rejectsCode(f.service.start('bob','+79991234567'),409);
    assert.equal(f.service.status('bob').homeRegion,'UNASSIGNED');
  }finally{f.close();}
});

test('residence is self-declared, independent of verified phone region',async()=>{
  const f=makeFixture(false);
  try{
    let profile=f.service.declareResidence('alice','DE');
    assert.equal(profile.residenceCountryIso2,'DE');
    assert.equal(profile.residenceVerified,false);
    assert.equal(profile.homeRegion,'UNASSIGNED');
    assert.equal(profile.regionSource,'unverified');
    profile=f.service.declareResidence('alice','KZ');
    assert.equal(profile.residenceCountryIso2,'KZ');
    profile=f.service.declareResidence('alice',null);
    assert.equal(profile.residenceCountryIso2,null);
    assert.throws(()=>f.service.declareResidence('alice','EU'),/ISO/);
    assert.throws(()=>f.service.declareResidence('alice','XX'),/ISO/);
  }finally{f.close();}
});

test('no full numbers, raw OTPs or fingerprint secret appear in SQLite tables',async()=>{
  const f=makeFixture();
  try{
    await f.service.start('alice','+79991234567');
    await f.service.confirm('alice','+79991234567','123456');
    const row=f.db.prepare('SELECT * FROM user_phone_identities WHERE user_id=?').get('alice') as any;
    assert.equal(row.last4,'4567');
    assert.match(row.phone_fingerprint,/^[0-9a-f]{64}$/);
    assert.equal(row.phone_fingerprint.includes('7999'),false);
    assert.equal(JSON.stringify(row).includes('+79991234567'),false);
    assert.equal(JSON.stringify(row).includes('123456'),false);
    assert.equal(JSON.stringify(row).includes(SECRET),false);
    assert.equal(f.service.status('alice').phoneLast4,'4567');
    assert.equal(JSON.stringify(f.service.status('alice')).includes(row.phone_fingerprint),false);
  }finally{f.close();}
});

test('unlink removes phone fingerprints and pending OTP data but keeps separate residence claim',async()=>{
  const f=makeFixture();
  try{
    f.service.declareResidence('alice','DE');
    await f.service.start('alice','+79991234567');
    await f.service.confirm('alice','+79991234567','123456');
    assert.equal(f.service.status('alice').homeRegion,'RU');
    const status=f.service.unlinkPhone('alice');
    assert.equal(status.phoneVerified,false);
    assert.equal(status.phoneLast4,null);
    assert.equal(status.homeRegion,'UNASSIGNED');
    assert.equal(status.regionSource,'unverified');
    assert.equal(status.residenceCountryIso2,'DE');
    for(const table of ['user_phone_identities','pending_phone_verifications','phone_otp_events']){
      const count=(f.db.prepare(`SELECT COUNT(*) c FROM ${table} WHERE user_id=?`).get('alice') as {c:number}).c;
      assert.equal(count,0);
    }
    await f.service.start('bob','+79991234567');
    assert.equal((await f.service.confirm('bob','+79991234567','123456')).homeRegion,'RU');
  }finally{f.close();}
});

test('schema is repeatable without clearing previously verified identities',async()=>{
  const f=makeFixture();
  try{
    await f.service.start('alice','+79991234567');
    await f.service.confirm('alice','+79991234567','123456');
    ensurePhoneRegionSchema(f.db);
    assert.equal(f.service.status('alice').phoneVerified,true);
  }finally{f.close();}
});
