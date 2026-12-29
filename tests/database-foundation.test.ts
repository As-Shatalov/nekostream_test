import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase, databasePath } from '../src/server/database/connection.ts';
import { schema } from '../src/server/database/schema.ts';
import { initializeSchema } from '../src/server/database/migrations.ts';
import { createTagRepository } from '../src/server/database/tags.ts';
import { createNotificationRepository } from '../src/server/database/notifications.ts';
import { createDatabaseSeeder } from '../src/server/database/seed.ts';
import { publicUser } from '../src/server/database/users.ts';
import { now, uid } from '../src/server/database/values.ts';
import type { DatabaseSync } from 'node:sqlite';

function addUserVideo(db:DatabaseSync){
  db.prepare("INSERT INTO users(id,email,username,display_name,password_hash,created_at) VALUES ('u','u@example.test','user','User','hash',?)").run(now());
  db.prepare("INSERT INTO videos(id,creator_id,title,video_url,published_at,created_at,views) VALUES ('v','u','Video','/uploads/v.mp4',?,?,7)").run(now(),now());
}
function legacy(db:DatabaseSync){
  // Reproduce the historical video_views layout lacking the new credit columns.
  db.exec(schema);
  addUserVideo(db);
  db.exec(`DROP TABLE video_views;
  CREATE TABLE video_views (
    id TEXT PRIMARY KEY, video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE, user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    session_id TEXT NOT NULL, watch_seconds INTEGER NOT NULL DEFAULT 0,
    completion REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL
  );
  INSERT INTO video_views VALUES ('old','v','u','s1',6,0.2,'2025-01-01');
  INSERT INTO video_views VALUES ('short','v','u','s2',3,0.1,'2025-01-02');`);
}

test('connection factory creates directories and preserves SQLite pragmas',()=>{
  const root=mkdtempSync(join(tmpdir(),'neko-db-'));
  const file=join(root,'nested','app.db');
  try {
    assert.equal(databasePath({}),resolve('./data/nekostream.db'));
    assert.equal(databasePath({DATABASE_FILE:file}),file);
    const db=openDatabase(file);
    try {
      assert.equal(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys,1);
      assert.equal(db.prepare('PRAGMA journal_mode').get()?.journal_mode,'wal');
      assert.equal(db.prepare('PRAGMA busy_timeout').get()?.timeout,5000);
      initializeSchema(db);
      addUserVideo(db);
    }finally{db.close();}
    assert.ok(existsSync(file));
    const reopened=openDatabase(file);
    try {
      initializeSchema(reopened);
      assert.equal(reopened.prepare("SELECT views FROM videos WHERE id='v'").get()?.views,7);
      assert.equal(reopened.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok');
      assert.equal(reopened.prepare('PRAGMA foreign_key_check').all().length,0);
    }finally{reopened.close();}
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('fresh initialization creates core and regional schema and repeated initialization retains policies',()=>{
  const db=openDatabase(':memory:');
  try {
    initializeSchema(db);
    addUserVideo(db);
    db.exec("UPDATE region_policies SET service_mode='read_only' WHERE code='EU'");
    db.exec("UPDATE users SET home_region='EU',region_source='manual_review' WHERE id='u'");
    initializeSchema(db);
    assert.equal(db.prepare("SELECT service_mode FROM region_policies WHERE code='EU'").get()?.service_mode,'read_only');
    assert.equal(db.prepare("SELECT home_region FROM users WHERE id='u'").get()?.home_region,'EU');
    for(const table of ['regional_nodes','user_phone_identities','upload_sessions','video_views','notifications']){
      assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table),table);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM region_policies').get()?.c,4);
  }finally{db.close();}
});

test('legacy view schema gets missing columns before index and backfills old credits once',()=>{
  const db=openDatabase(':memory:');
  try {
    legacy(db);
    initializeSchema(db);
    assert.deepEqual({...db.prepare("SELECT counted,counted_at,last_seen_at FROM video_views WHERE id='old'").get()},{counted:1,counted_at:'2025-01-01',last_seen_at:'2025-01-01'});
    assert.equal(db.prepare("SELECT counted FROM video_views WHERE id='short'").get()?.counted,0);
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_views_video_viewer'").get());
    db.exec("UPDATE video_views SET watch_seconds=10 WHERE id='short'");
    initializeSchema(db);
    assert.equal(db.prepare("SELECT counted FROM video_views WHERE id='short'").get()?.counted,0);
    assert.equal(db.prepare("SELECT views FROM videos WHERE id='v'").get()?.views,7);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
  }finally{db.close();}
});

test('modern uncredited view sessions are not silently credited at startup',()=>{
  const db=openDatabase(':memory:');
  try {
    initializeSchema(db);
    addUserVideo(db);
    db.exec("INSERT INTO video_views(id,video_id,session_id,watch_seconds,counted,created_at) VALUES ('current','v','session',10,0,'2026-01-01')");
    initializeSchema(db);
    assert.deepEqual({...db.prepare("SELECT counted,counted_at FROM video_views WHERE id='current'").get()},{counted:0,counted_at:null});
    assert.equal(db.prepare("SELECT views FROM videos WHERE id='v'").get()?.views,7);
  }finally{db.close();}
});

test('migration failure rolls back schema additions, indexes and backfill',()=>{
  const db=openDatabase(':memory:');
  try {
    legacy(db);
    db.exec("CREATE TRIGGER reject_update BEFORE UPDATE ON video_views BEGIN SELECT RAISE(ABORT,'fixture migration failure'); END");
    assert.throws(()=>initializeSchema(db),/fixture migration failure/);
    const cols=db.prepare('PRAGMA table_info(video_views)').all().map(row=>row.name);
    assert.equal(cols.includes('counted'),false);
    assert.equal(cols.includes('viewer_key'),false);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='idx_views_video_viewer'").get(),undefined);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='region_policies'").get(),undefined);
    assert.equal(db.prepare("SELECT watch_seconds FROM video_views WHERE id='old'").get()?.watch_seconds,6);
    db.exec('DROP TRIGGER reject_update');
    initializeSchema(db);
    assert.equal(db.prepare("SELECT counted FROM video_views WHERE id='old'").get()?.counted,1);
  }finally{db.close();}
});

test('tag and notification repositories use the injected database independently',()=>{
  const a=openDatabase(':memory:'),b=openDatabase(':memory:');
  try {
    initializeSchema(a);initializeSchema(b);addUserVideo(a);addUserVideo(b);
    const tags=createTagRepository(a),other=createTagRepository(b);
    tags.setVideoTags('v',['Art','Art','ART'],'user');
    assert.equal(tags.getVideoTags('v').length,1);
    assert.equal(other.getVideoTags('v').length,0);
    assert.equal(tags.ensureTag('art')?.id,tags.ensureTag('Art')?.id);
    createNotificationRepository(a).notify('u','fixture','x'.repeat(600),{actorId:'u',context:{test:true}});
    assert.deepEqual({...a.prepare('SELECT length(message) AS length,context_json FROM notifications').get()},{length:500,context_json:'{"test":true}'});
    assert.equal(b.prepare('SELECT COUNT(*) AS c FROM notifications').get()?.c,0);
    assert.equal(publicUser({id:'u',password_hash:'secret'}).password_hash,undefined);
    assert.equal(publicUser(null),null);
    assert.notEqual(uid(),uid());
  }finally{a.close();b.close();}
});

test('seeder preserves existing video rows and does not duplicate demo data on repeated runs',()=>{
  const a=openDatabase(':memory:'),b=openDatabase(':memory:');
  try {
    initializeSchema(a);
    const seed=createDatabaseSeeder(a,createTagRepository(a));
    seed.seedIfEmpty();
    const counts=()=>['users','videos','streams','categories'].map(table=>a.prepare('SELECT COUNT(*) AS c FROM '+table).get()?.c);
    assert.deepEqual(counts(),[4,12,3,7]);
    seed.seedIfEmpty();
    assert.deepEqual(counts(),[4,12,3,7]);
    initializeSchema(b);addUserVideo(b);
    createDatabaseSeeder(b,createTagRepository(b)).seedIfEmpty();
    assert.equal(b.prepare('SELECT COUNT(*) AS c FROM users').get()?.c,1);
    assert.equal(b.prepare('SELECT views FROM videos').get()?.views,7);
    assert.equal(createTagRepository(b).getVideoTags('v').length,2);
  }finally{a.close();b.close();}
});
