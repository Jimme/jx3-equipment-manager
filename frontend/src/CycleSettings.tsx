import {useState,useEffect} from 'react'
import {api} from './api'
import {requestId} from './requestId'
import {RaidCDSettings} from './RaidCDSettings'
import {BuffSettings} from './Outfit'
import type {Data,Run} from './types'

export function CycleSettings({data,run,pending,onDirty}:{data:Data;run:Run;pending:boolean;onDirty:(v:boolean)=>void}){
 const [id,choose]=useState(data.cycleId)
 const cycles=data.workspace.cycles,c=cycles.find(x=>x.id===id)
 const [dirty,mark]=useState(false),[draft,edit]=useState('')
 const [except,setExcept]=useState<string[]>(),[copy,copyFrom]=useState(false)
 const [raidDirty,markRaid]=useState(false)
 const unsaved=dirty||!!draft||!!except||raidDirty
 useEffect(()=>onDirty(unsaved),[unsaved,onDirty])
 function select(x:string){choose(x);mark(false);edit('');setExcept(undefined);copyFrom(false)}
 const holes=except??c?.socket_exempt_types.split(',').filter(Boolean)??[]
 return <div className="outfit cycle-settings">
 <RaidCDSettings value={data.workspace.raid_cd} run={run} onDirty={markRaid} blocked={dirty||!!draft||!!except}/>
 <fieldset disabled={raidDirty} className="cycle-body">
 <div className="out-tools">
 {cycles.length>0&&<label>查看周期 <select value={id} disabled={unsaved} onChange={e=>select(e.target.value)}>{cycles.map(x=><option key={x.id} value={x.id}>{x.name}{x.id===data.cycleId?'（当前）':x.archived?'（归档）':''}</option>)}</select></label>}
 {c&&!c.archived&&c.id!==data.cycleId&&<button disabled={unsaved} onClick={()=>void run(()=>api('/workspace/active-cycle','PUT',{cycle_id:id}),'已切换周期')}>设为当前周期</button>}
 {c&&<details><summary>管理周期</summary>
 <button disabled={unsaved||c.archived} onClick={()=>{const name=prompt('周期名称',c.name);if(name&&name!==c.name)void run(()=>api('/cycles/'+id,'PUT',{name,expected_version:c.version}),'已改名')}}>改名</button>
 <button disabled={unsaved||id===data.cycleId} onClick={()=>void run(()=>api('/cycles/'+id+'/archive','PUT',{expected_version:c.version,archived:!c.archived}),'已更新')}>{c.archived?'恢复周期':'归档周期'}</button>
 <button disabled={unsaved} className="danger" onClick={()=>{if(confirm('只删除未使用的空周期？'))void run(async()=>{const res=await api<{active_cycle_id:string}>('/cycles/'+id+'?expected_version='+c.version,'DELETE');select(res.active_cycle_id||'')},'已删除')}}>删除空周期</button></details>}
 </div>
 <form className="out-fields" onSubmit={e=>{e.preventDefault()
 if(copy&&!confirm('新建并切换周期，同时沿用当前查看周期的免孔、体质与增益参数？请核实数值。'))return
 void run(async()=>{const res=await api<{id:string}>('/cycles','POST',{name:draft,request_id:requestId(),copy_id:copy?id:null});select(res.id)},'已创建并切换周期')}}>
 <input required aria-label="周期名称" placeholder="新周期名称" value={draft} onChange={e=>edit(e.target.value)}/>
 {c&&<label><input type="checkbox" checked={copy} onChange={e=>copyFrom(e.target.checked)}/>复制所选周期参数</label>}
 <button disabled={dirty||!!except} className="primary">创建周期</button></form>
 {c&&!c.archived&&<><details><summary>免体质孔部位 · 只影响比较</summary>
 <div className="out-fields">{data.workspace.slots.filter(x=>!x.key.startsWith('ring')).map(x=><label key={x.key}><input type="checkbox" checked={holes.includes(x.key)} onChange={e=>setExcept(e.target.checked?[...holes,x.key]:holes.filter(h=>h!==x.key))}/>{x.name}</label>)}
 <button disabled={!except} onClick={()=>void run(()=>api('/cycles/'+id,'PUT',{name:c.name,expected_version:c.version,socket_exempt_types:holes.join(',')}),'免孔设置已更新',()=>setExcept(undefined))}>保存免孔设置</button></div></details>
 <BuffSettings key={id} id={id} run={run} dirty={mark}/></>}
 </fieldset>
 </div>
}
