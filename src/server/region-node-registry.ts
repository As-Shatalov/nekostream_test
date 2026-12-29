import type { DatabaseSync } from 'node:sqlite';
import { isRegionCode, type RegionCode } from './region-policy.ts';

export const NODE_ROLES = ['api','database','storage','cdn','worker'] as const;
export const NODE_STATES = ['planned','ready','maintenance','retired'] as const;
type NodeRole = typeof NODE_ROLES[number];
type NodeState = typeof NODE_STATES[number];
type NodeInput = {id:string;region:RegionCode;role:NodeRole;label:string;endpoint:string;state:NodeState};
type NodeRow = NodeInput & {created_at:string;updated_at:string;updated_by:string};

export function ensureNodeRegistrySchema(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS regional_nodes (
    id TEXT PRIMARY KEY, region TEXT NOT NULL REFERENCES region_policies(code),
    role TEXT NOT NULL CHECK(role IN ('api','database','storage','cdn','worker')),
    label TEXT NOT NULL, endpoint TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL CHECK(state IN ('planned','ready','maintenance','retired')),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_regional_nodes_region ON regional_nodes(region,role,state);`);
}

export function validNodeId(id: string) { return /^[a-z0-9][a-z0-9-]{0,62}$/.test(id); }

function normalized(input: NodeInput): NodeInput {
  if(!validNodeId(input.id) || !isRegionCode(input.region) || !NODE_ROLES.includes(input.role) || !NODE_STATES.includes(input.state)) throw new Error('Invalid node identity or state');
  const label=input.label.trim();
  if(!label || label.length>100) throw new Error('Invalid node label');
  let endpoint=input.endpoint.trim();
  if(endpoint) {
    if(endpoint.length>500) throw new Error('Endpoint too long');
    const url=new URL(endpoint);
    if(url.protocol!=='https:' || url.username || url.password || url.search || url.hash || url.pathname!=='/') throw new Error('Endpoint must be an HTTPS origin without credentials or path');
    endpoint=url.origin;
  }
  return {...input,label,endpoint};
}

export function getRegionalNode(db:DatabaseSync,id:string): NodeRow | undefined {
  return db.prepare('SELECT * FROM regional_nodes WHERE id=?').get(id) as NodeRow|undefined;
}

export function listRegionalNodes(db:DatabaseSync,localId:string,localRegion:RegionCode) {
  const rows=db.prepare('SELECT * FROM regional_nodes ORDER BY region,role,id').all() as NodeRow[];
  return rows.map(row=>({...row, observation:row.id===localId && row.region===localRegion && row.role==='api' ? 'current_instance' : 'unverified'}));
}

/** Inventory only: no DNS lookups, network probes or automatic placement. */
export function createRegionalNode(db:DatabaseSync,input:NodeInput,actor:string) {
  const n=normalized(input);
  const stamp=new Date().toISOString();
  db.prepare('INSERT INTO regional_nodes(id,region,role,label,endpoint,state,created_at,updated_at,updated_by) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(n.id,n.region,n.role,n.label,n.endpoint,n.state,stamp,stamp,actor);
  return getRegionalNode(db,n.id)!;
}

export function updateRegionalNode(db:DatabaseSync,id:string,changes:Pick<NodeInput,'label'|'endpoint'|'state'>,actor:string) {
  const current=getRegionalNode(db,id);
  if(!current) throw new Error('Node not found');
  const n=normalized({...current,...changes,id:current.id,region:current.region,role:current.role});
  if(current.state==='retired' && n.state!=='retired') throw new Error('Retired node cannot be reactivated; register a new ID');
  db.prepare('UPDATE regional_nodes SET label=?,endpoint=?,state=?,updated_at=?,updated_by=? WHERE id=?')
    .run(n.label,n.endpoint,n.state,new Date().toISOString(),actor,id);
  return getRegionalNode(db,id)!;
}
