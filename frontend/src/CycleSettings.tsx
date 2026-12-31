import {GradeRules} from './GradeRules'
import {confirmRisk} from './Modal'
import {useState,useLayoutEffect} from 'react'
import {api} from './api'
import {requestId} from './requestId'
import {RaidCDSettings} from './RaidCDSettings'
import {BuffSettings} from './Outfit'
import type {Data,Run} from './types'

import {Tabs} from './Tabs'

export function CycleSettings({data,run,pending,onDirty,clearNotice}:{clearNotice:()=>void;data:Data;run:Run;pending:boolean;onDirty:(v:boolean)=>void}){
 const [id,choose]=useState(data.cycleId)
 const cycles=data.workspace.cycles,c=cycles.find(x=>x.id===id)
 const [tab,setTab]=useState(id?1:0)
 const [mode,setMode]=useState<'new'|'rename'|'manage'|''>(id?'':'new')
 const [dirty,mark]=useState(false),[draft,edit]=useState('')
 const [except,setExcept]=useState<string[]>(),[copy,copyFrom]=useState(false)
 const [revision,setRevision]=useState<number>()
 const [raidDirty,markRaid]=useState(false)
 const original=c?.socket_exempt_types.split(',').filter(Boolean)??[]
 const holesChanged=!!except&&(except.length!==original.length||except.some(x=>!original.includes(x)))
 const nameChanged=mode==='rename'?draft.trim()!==(c?.name??''):mode==='new'&&!!draft.trim()
 const [ruleDirty,setRuleDirty]=useState(false)
 const [ruleModified,markRuleModified]=useState(false)
 const unsaved=ruleModified||dirty||nameChanged||holesChanged||copy||raidDirty
 useLayoutEffect(()=>onDirty(unsaved),[unsaved,onDirty])
 function select(x:string,next=tab){
  if(pending||unsaved&&!confirm('有未保存的设置，放弃修改并切换？'))return
  clearNotice();reset(x);setTab(next)
 }
 function reset(x:string){
  choose(x);mark(false);edit('');setExcept(undefined);copyFrom(false);markRaid(false);setMode(x?'':'new');setRevision(undefined)
 }
 const holes=except??c?.socket_exempt_types.split(',').filter(Boolean)??[]
 const rename=mode==='rename'
 return <div className="outfit cycle-settings">
 <Tabs title="设置分类" labels={['装备周期','体质与增益','副本进度']} active={tab} select={next=>select(id,next)}/>
 {tab===2?<RaidCDSettings value={data.workspace.raid_cd} run={run} onDirty={markRaid} blocked={pending}/>:
 <div className="cycle-body">
 {cycles.length>0&&<div className="out-tools">
 <label>正在查看 <select aria-label="正在查看" value={id} onChange={e=>select(e.target.value)}>{cycles.map(x=><option key={x.id} value={x.id}>{x.name}{x.id===data.cycleId?'（当前）':x.archived?'（归档）':''}</option>)}</select></label>
 {c&&!c.archived&&c.id!==data.cycleId&&<button disabled={unsaved} onClick={()=>void run(()=>api('/workspace/active-cycle','PUT',{cycle_id:id}),'已切换周期')}>设为当前周期</button>}
 {tab===0&&c&&<>
 <button disabled={unsaved} aria-expanded={mode==='manage'} onClick={()=>{reset(id);setMode(mode==='manage'?'':'manage')}}>管理周期</button>
 <button disabled={unsaved} onClick={()=>{reset(id);setMode('new')}}>＋ 新建周期</button></>}
 </div>}
 {tab===1?c?<BuffSettings key={id} id={id} name={c.name} archived={c.archived} run={run} dirty={mark}/>:<button onClick={()=>select('',0)}>先创建装备周期</button>:<>
 {mode==='manage'&&c&&<div className="out-tools inset">
 <button disabled={c.archived} onClick={()=>{setMode('rename');edit(c.name);setRevision(c.version)}}>改名</button>
 <button disabled={id===data.cycleId} onClick={()=>void run(()=>api('/cycles/'+id+'/archive','PUT',{expected_version:c.version,archived:!c.archived}),'已更新',()=>reset(id))}>{c.archived?'恢复周期':'归档周期'}</button>
 <button className="danger" onClick={async()=>{if(await confirmRisk('永久删除未使用的空周期「'+c.name+'」？无法撤销。'))void run(async()=>{const res=await api<{active_cycle_id:string}>('/cycles/'+id+'?expected_version='+c.version,'DELETE');reset(res.active_cycle_id||'')},'已删除')}}>删除空周期</button></div>}
 {rename||mode==='new'?<form className="cycle-create inset" onSubmit={e=>{e.preventDefault()
 if(!draft.trim())return
 if(rename){void run(()=>api('/cycles/'+id,'PUT',{name:draft.trim(),expected_version:revision}),'已改名',()=>reset(id));return}
 if(copy&&!confirm('新建并切换周期，同时沿用「'+c?.name+'」的免孔、体质与增益参数（特殊装备规则不复制）？请核实数值。'))return
 void run(async()=>{const res=await api<{id:string}>('/cycles','POST',{name:draft.trim(),request_id:requestId(),copy_id:copy?id:null});reset(res.id)},'已创建并切换周期')}}>
 <label>周期名称<input required autoFocus placeholder="新周期名称" value={draft} onChange={e=>edit(e.target.value)}/></label>
 {c&&!rename&&<label className="check"><input type="checkbox" checked={copy} onChange={e=>copyFrom(e.target.checked)}/>复制「{c.name}」的免孔、体质与增益参数</label>}
 <div className="form-foot">{c&&<button type="button" onClick={()=>reset(id)}>取消</button>}<button disabled={!draft.trim()||!nameChanged} className="primary">{rename?'保存名称':'创建并切换'}</button></div></form>
 :c&&mode!=='manage'&&<>
 <GradeRules key={id} data={data} cycle={c} run={run} dirty={setRuleDirty} modified={markRuleModified} disabled={pending||holesChanged}/>
 <div className="out-tools"><b>免体质孔部位</b><small>只影响比较，不改变实际体质</small></div>
 <div className="hole-list">{data.workspace.slots.filter(x=>!x.key.startsWith('ring')).map(x=><label className="check" key={x.key}><input disabled={ruleDirty||c.archived} type="checkbox" checked={holes.includes(x.key)} onChange={e=>{setRevision(revision??c.version);setExcept(e.target.checked?[...holes,x.key]:holes.filter(h=>h!==x.key))}}/>{x.name}</label>)}</div>
 <div className="out-tools"><small>戒指一、戒指二固定免孔</small>已选 {holes.length} 个部位 · 仅影响比较，不改变实际孔位</div>
 {ruleDirty?null:c.archived?<small>已归档，只读</small>:<div className="form-foot"><small>{c.name}{holesChanged?' · 未保存':''}</small><button disabled={!holesChanged} onClick={()=>reset(id)}>取消</button>
 <button className="primary" disabled={!holesChanged} onClick={()=>void run(()=>api('/cycles/'+id,'PUT',{name:c.name,expected_version:revision,socket_exempt_types:holes.join(',')}),'免孔设置已更新',()=>reset(id))}>保存免孔设置</button></div>}
 </>}
 </>}
 </div>}
 </div>
}
