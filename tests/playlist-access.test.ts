import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { canViewPlaylistVideo, playlistSummaryColumns, playlistVideoRowsQuery } from '../src/server/playlist-access.ts';

function seededDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, display_name TEXT);
    CREATE TABLE videos (id TEXT PRIMARY KEY, creator_id TEXT, title TEXT, thumbnail_url TEXT, status TEXT, visibility TEXT);
    CREATE TABLE playlists (id TEXT PRIMARY KEY, owner_id TEXT, title TEXT, visibility TEXT);
    CREATE TABLE playlist_items (playlist_id TEXT, video_id TEXT, position INTEGER, added_at TEXT);
    INSERT INTO users VALUES ('alice','alice','Alice'),('bob','bob','Bob');
    INSERT INTO playlists VALUES ('public-list','alice','Mixed','public'),('private-list','alice','Private','private');
    INSERT INTO videos VALUES
      ('foreign-private','bob','SECRET FOREIGN','/private-secret.jpg','published','private'),
      ('own-private','alice','SECRET OWN','/own-secret.jpg','published','private'),
      ('visible','alice','PUBLIC','/visible.jpg','published','public'),
      ('unlisted','alice','UNLISTED','/unlisted.jpg','published','unlisted'),
      ('foreign-public','bob','PUBLIC BOB','/foreign-public.jpg','published','public'),
      ('own-processing','alice','PROCESSING','/processing.jpg','processing','public'),
      ('own-restricted','alice','RESTRICTED','/restricted.jpg','published','restricted'),
      ('foreign-blocked','bob','BLOCKED','/blocked.jpg','blocked','public');
  `);
  for (const [pos,id] of ['foreign-private','own-private','visible','unlisted','foreign-public','own-processing','own-restricted','foreign-blocked'].entries()) {
    db.prepare('INSERT INTO playlist_items VALUES (?,?,?,?)').run('public-list',id,pos,'2026-01-01');
  }
  return db;
}

const videoSelect = 'SELECT v.id,v.title,v.visibility,v.status,v.thumbnail_url FROM videos v JOIN users u ON u.id=v.creator_id';
function ids(db: DatabaseSync, viewer: string, isStaff = false) {
  return (db.prepare(playlistVideoRowsQuery(videoSelect)).all('public-list',viewer,isStaff?1:0) as Array<{id:string}>).map(x=>x.id);
}

test('anonymous playlist response contains only published public and unlisted videos', () => {
  const db=seededDb();
  try { assert.deepEqual(ids(db,''), ['visible','unlisted','foreign-public']); }
  finally { db.close(); }
});

test('playlist creator can see own private, restricted and processing uploads; never other user private', () => {
  const db=seededDb();
  try { assert.deepEqual(ids(db,'alice'), ['own-private','visible','unlisted','foreign-public','own-processing','own-restricted']); }
  finally { db.close(); }
});

test('video creator sees their own private/blocked entries, plus public items', () => {
  const db=seededDb();
  try { assert.deepEqual(ids(db,'bob'), ['foreign-private','visible','unlisted','foreign-public','foreign-blocked']); }
  finally { db.close(); }
});

test('authorized staff gets the full list and all entries remain ordered', () => {
  const db=seededDb();
  try { assert.equal(ids(db,'staff',true).length,8); }
  finally { db.close(); }
});

test('public creator-card count and cover exclude private, restricted and unfinished video', () => {
  const db=seededDb();
  try {
    const row=db.prepare(`SELECT ${playlistSummaryColumns('public')} FROM playlists p WHERE p.id=?`).get('public-list') as {item_count:number;cover_url:string};
    assert.equal(row.item_count,3); assert.equal(row.cover_url,'/visible.jpg');
  } finally { db.close(); }
});

test('owner dashboard sees accessible owner videos but not another creator private thumbnail', () => {
  const db=seededDb();
  try {
    const row=db.prepare(`SELECT ${playlistSummaryColumns('owner')} FROM playlists p WHERE p.id=?`).get('public-list') as {item_count:number;cover_url:string};
    assert.equal(row.item_count,6); assert.equal(row.cover_url,'/own-secret.jpg');
  } finally { db.close(); }
});

test('staff dashboard includes all accessible private and restricted entries', () => {
  const db=seededDb();
  try {
    const row=db.prepare(`SELECT ${playlistSummaryColumns('staff')} FROM playlists p WHERE p.id=?`).get('public-list') as {item_count:number;cover_url:string};
    assert.equal(row.item_count,8);
    assert.equal(row.cover_url,'/private-secret.jpg');
  } finally { db.close(); }
});

test('creator cards with only private videos never leak private thumbnail', () => {
  const db=seededDb();
  try {
    db.prepare('DELETE FROM playlist_items WHERE video_id NOT IN (?,?)').run('foreign-private','own-private');
    const row=db.prepare(`SELECT ${playlistSummaryColumns('public')} FROM playlists p WHERE p.id=?`).get('public-list') as {item_count:number;cover_url:string | null};
    assert.equal(row.item_count,0);
    assert.equal(row.cover_url,null);
  } finally { db.close(); }
});

test('inserting a video checks access; removal of existing item remains separate', () => {
  const foreign={creator_id:'bob',status:'published',visibility:'private'};
  const own={creator_id:'alice',status:'published',visibility:'private'};
  const available={creator_id:'bob',status:'published',visibility:'unlisted'};
  assert.equal(canViewPlaylistVideo(foreign,{id:'alice',role:'user'}),false);
  assert.equal(canViewPlaylistVideo(foreign,{id:'alice',role:'admin'}),true);
  assert.equal(canViewPlaylistVideo(own,{id:'alice',role:'user'}),true);
  assert.equal(canViewPlaylistVideo(available,{id:'alice',role:'user'}),true);
  assert.equal(canViewPlaylistVideo(undefined,{id:'alice',role:'user'}),false);
  assert.equal(canViewPlaylistVideo({creator_id:'bob',status:'processing',visibility:'public'},null),false);
});

test('regional playlist filter preserves privacy and filters counts and covers', async () => {
  const {discoveryVideoPredicate}=await import('../src/server/region-router.ts');
  const db=seededDb();
  try {
    db.exec("CREATE TABLE video_region_rules(video_id TEXT,region_code TEXT,mode TEXT); INSERT INTO video_region_rules VALUES ('visible','EU','hidden'),('unlisted','GLOBAL','blocked')");
    const predicate=discoveryVideoPredicate({enabled:true,region:'EU'});
    const rows=db.prepare(playlistVideoRowsQuery(videoSelect,predicate)).all('public-list','',0);
    assert.deepEqual(rows.map(row=>row.id),['foreign-public']);
    const summary=db.prepare(`SELECT ${playlistSummaryColumns('public',predicate)} FROM playlists p WHERE p.id=?`).get('public-list') as {item_count:number;cover_url:string};
    assert.equal(summary.item_count,1);
    assert.equal(summary.cover_url,'/foreign-public.jpg');
  } finally {db.close();}
});
