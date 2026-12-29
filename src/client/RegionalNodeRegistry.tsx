import { useEffect, useState, type FormEvent } from 'react';
import { api } from './api.ts';

type Region = 'GLOBAL'|'EU'|'RU'|'OTHER';
type Role = 'api'|'database'|'storage'|'cdn'|'worker';
type State = 'planned'|'ready'|'maintenance'|'retired';
type Node = {id:string;region:Region;role:Role;label:string;endpoint:string;state:State;observation:string};
type Fields = Pick<Node,'label'|'endpoint'|'state'>;
const roles:Role[]=['api','database','storage','cdn','worker'];
const states:State[]=['planned','ready','maintenance','retired'];
const regions:Region[]=['GLOBAL','EU','RU','OTHER'];
const stateLabels:Record<State,string>={planned:'Запланирован',ready:'Готов (заявлено)',maintenance:'Обслуживание',retired:'Выведен из эксплуатации'};

function NodeFields({value,onChange,retired=false}:{value:Fields;onChange:(next:Fields)=>void;retired?:boolean}) {
  return <>
    <label>Название<input required maxLength={100} value={value.label} onChange={e=>onChange({...value,label:e.target.value})}/></label>
    <label>HTTPS-адрес (необязательно)<input value={value.endpoint} maxLength={500} placeholder="https://node.example.com" onChange={e=>onChange({...value,endpoint:e.target.value})}/></label>
    <label>Заявленное состояние<select value={value.state} disabled={retired} onChange={e=>onChange({...value,state:e.target.value as State})}>{states.map(state=><option key={state} value={state}>{stateLabels[state]}</option>)}</select></label>
  </>;
}
function NodeEditor({node,reload}:{node:Node;reload:()=>Promise<void>}) {
  const [fields,setFields]=useState<Fields>({label:node.label,endpoint:node.endpoint,state:node.state});
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  useEffect(()=>{setFields({label:node.label,endpoint:node.endpoint,state:node.state});},[node.label,node.endpoint,node.state]);
  async function save(e:FormEvent) {
    e.preventDefault();
    if(fields.state==='retired' && node.state!=='retired' && !window.confirm('Вывести узел из эксплуатации? Повторная активация этого ID невозможна.'))return;
    setBusy(true);setMessage('');
    try{await api('/api/admin/regional-nodes/'+encodeURIComponent(node.id),{method:'PATCH',body:JSON.stringify(fields)});await reload();setMessage('Сохранено');}
    catch(e){setMessage(String(e));}finally{setBusy(false);}
  }
  return <section className="panel"><h4>{node.id} · {node.region} · {node.role}</h4>
    <p>{node.observation==='current_instance'?'Текущий экземпляр API (совпадение конфигурации)':'Состояние не проверено по сети'}</p>
    <form onSubmit={save}><NodeFields value={fields} onChange={setFields} retired={node.state==='retired'}/><button disabled={busy} className="secondary">Сохранить</button>{message&&<small>{message}</small>}</form>
  </section>;
}
export default function RegionalNodeRegistry() {
  const [nodes,setNodes]=useState<Node[]>([]);
  const [local,setLocal]=useState('');
  const [id,setId]=useState('');
  const [region,setRegion]=useState<Region>('GLOBAL');
  const [role,setRole]=useState<Role>('api');
  const [fields,setFields]=useState<Fields>({label:'',endpoint:'',state:'planned'});
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function reload(){
    const data=await api<{nodes:Node[];localNodeId:string|null;localRegion:Region}>('/api/admin/regional-nodes');
    setNodes(data.nodes);setLocal((data.localNodeId??'не задан')+' · '+data.localRegion);
  }
  useEffect(()=>{void reload().catch(e=>setError(String(e)));},[]);
  async function create(e:FormEvent){
    e.preventDefault();setBusy(true);setError('');
    try{await api('/api/admin/regional-nodes',{method:'POST',body:JSON.stringify({id,region,role,...fields})});setId('');setFields({label:'',endpoint:'',state:'planned'});await reload();}
    catch(e){setError(String(e));}finally{setBusy(false);}
  }
  return <section className="panel"><h3>Реестр региональных серверов</h3>
    <p>Инвентаризация узлов. Маршрутизация, автоматические проверки доступности и перенос данных не включены.</p>
    <p>Текущий экземпляр: {local||'—'}</p>
    {error&&<p className="danger">{error}</p>}
    <details><summary>Зарегистрировать узел</summary><form onSubmit={create}>
      <label>ID<input required pattern="[a-z0-9][a-z0-9-]{0,62}" maxLength={63} placeholder="eu-api-01" value={id} onChange={e=>setId(e.target.value)}/></label>
      <label>Регион<select value={region} onChange={e=>setRegion(e.target.value as Region)}>{regions.map(r=><option key={r}>{r}</option>)}</select></label>
      <label>Назначение<select value={role} onChange={e=>setRole(e.target.value as Role)}>{roles.map(r=><option key={r}>{r}</option>)}</select></label>
      <NodeFields value={fields} onChange={setFields}/><button className="primary" disabled={busy}>Добавить узел</button>
    </form></details>
    <button className="secondary" onClick={()=>void reload().catch(e=>setError(String(e)))}>Обновить список</button>
    {!nodes.length&&<p>Узлы ещё не зарегистрированы.</p>}
    {nodes.map(node=><NodeEditor key={node.id} node={node} reload={reload}/>)}
  </section>;
}
