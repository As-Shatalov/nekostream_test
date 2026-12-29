import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureRegionSchema } from '../src/server/region-store.ts';
import { ensureNodeRegistrySchema, createRegionalNode, updateRegionalNode, listRegionalNodes, getRegionalNode, validNodeId } from '../src/server/region-node-registry.ts';

function fixture(){
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE videos(id TEXT PRIMARY KEY)');
  ensureRegionSchema(db);ensureNodeRegistrySchema(db);
  return db;
}
const sample={id:'eu-api-01',region:'EU',role:'api',label:' Europe API ',endpoint:'https://example.com/',state:'planned'} as const;

test('node registry schema is idempotent and keeps existing regional policies',()=>{
  const db=fixture();
  try{
    createRegionalNode(db,sample,'admin');
    ensureNodeRegistrySchema(db);
    assert.equal(getRegionalNode(db,sample.id)?.label,'Europe API');
    assert.equal(getRegionalNode(db,sample.id)?.endpoint,'https://example.com');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM region_policies').get()?.c,4);
  }finally{db.close();}
});
test('node IDs are unique, validated and role/region are immutable during edits',()=>{
  const db=fixture();
  try{
    assert.equal(validNodeId('EU API'),false);
    assert.equal(validNodeId('../x'),false);
    createRegionalNode(db,sample,'admin');
    assert.throws(()=>createRegionalNode(db,{...sample,region:'RU'},'admin'));
    const updated=updateRegionalNode(db,sample.id,{label:'New label',endpoint:'',state:'ready'},'second');
    assert.equal(updated.region,'EU');assert.equal(updated.role,'api');assert.equal(updated.updated_by,'second');
    assert.equal(updated.state,'ready');
  }finally{db.close();}
});
test('registry accepts HTTPS origins only, no credentials or arbitrary URL components',()=>{
  const db=fixture();
  try{
    for(const endpoint of ['http://example.com','https://user:pass@example.com','https://example.com/path','https://example.com/?token=x','https://example.com/#secret','file:///tmp/x']){
      assert.throws(()=>createRegionalNode(db,{...sample,endpoint},'admin'),/HTTPS origin/);
    }
    assert.equal(createRegionalNode(db,{...sample,endpoint:''},'admin').endpoint,'');
  }finally{db.close();}
});
test('declared ready is not proof of health; current instance requires identity, role and region match',()=>{
  const db=fixture();
  try{
    createRegionalNode(db,{...sample,state:'ready'},'admin');
    createRegionalNode(db,{...sample,id:'eu-storage-01',role:'storage',state:'ready'},'admin');
    assert.equal(listRegionalNodes(db,'','EU').every(n=>n.observation==='unverified'),true);
    assert.equal(listRegionalNodes(db,sample.id,'RU').every(n=>n.observation==='unverified'),true);
    assert.equal(listRegionalNodes(db,'eu-storage-01','EU').every(n=>n.observation==='unverified'),true);
    assert.equal(listRegionalNodes(db,sample.id,'EU').filter(n=>n.observation==='current_instance').length,1);
  }finally{db.close();}
});
test('retired node identity cannot be reused or reactivated',()=>{
  const db=fixture();
  try{
    createRegionalNode(db,sample,'admin');
    updateRegionalNode(db,sample.id,{label:'Retired',endpoint:'',state:'retired'},'admin');
    assert.throws(()=>updateRegionalNode(db,sample.id,{label:'Active',endpoint:'',state:'ready'},'admin'),/Retired/);
    assert.throws(()=>createRegionalNode(db,sample,'admin'));
    assert.equal(getRegionalNode(db,sample.id)?.state,'retired');
  }finally{db.close();}
});
