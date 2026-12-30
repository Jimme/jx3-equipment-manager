import {useState,useEffect,useLayoutEffect,useRef} from 'react'
import type {Data,Cycle,Run} from './types'
import {api} from './api'
import {kind,slots,rulesOf,type GradeRule,type Facts} from './grades'
import './grades.css'

type Info={id:number;subtype:number;name:string;grade:number;socket?:boolean|null;green?:boolean|null;quality?:Facts['quality']}
type Draft={slot:string;id:string;group:boolean;grade:string;index:number;version:number}
const valid=(v:string)=>/^\d+$/.test(v)&&Number(v)>0&&Number(v)<=2147483647
const title=(data:Data,slot:string)=>slot==='ring'?'戒指':data.workspace.slots.find(s=>s.key===slot)?.name??slot
export function Lookup({slot,id,apply}:{slot:string;id:string;apply:(item:Info)=>void}){
 const seq=useRef(0)
 const update=useRef(apply);update.current=apply
 useEffect(()=>{note('');return ()=>{seq.current++}},[id,slot])
 const [list,set]=useState<Info[]>([]),[msg,note]=useState(''),[busy,wait]=useState(false)
 useEffect(()=>{
   let live=true
   api<{data:{key:string;detail:Info}[]}>('/library').then(r=>{
     if(live)set(r.data.filter(x=>x.key.startsWith('std1:'+kind(slot)+':')&&slots[x.detail.subtype]===slot).map(x=>x.detail))
   }).catch(()=>{if(live)note('本地资料不可用，仍可手填')})
   return ()=>{live=false}
 },[slot])
 const local=list.find(x=>x.id===Number(id))
 return <div className="eq-lookup">
 {list.length>0&&<select aria-label="选用个人资料" value="" onChange={e=>{const found=list.find(x=>x.id===Number(e.target.value));if(found){note('');apply(found)}}}><option value="">个人资料库 · 本部位</option>{list.map(x=><option key={x.id} value={x.id}>{x.name} · {x.grade} 品 #{x.id}</option>)}</select>}
 {local?<button type="button" onClick={()=>apply(local)}>使用 {local.name} · {local.grade} 品</button>:<button type="button" disabled={busy||!valid(id)} onClick={async()=>{
   wait(true);note('');const turn=++seq.current
   try{
    const values=await api<Info[]>('/catalog/lookup','POST',{kind:kind(slot),ids:[Number(id)]})
    if(seq.current!==turn)return
    const info=values.find(v=>v.id===Number(id)&&slots[v.subtype]===slot)
    if(!info)note('未找到对应部位，请核实编号')
    else {note(info.name+' · '+info.grade+' 品');update.current(info)}
   }catch(e){if(seq.current===turn)note(e instanceof Error?e.message:'联网失败，请手动确认')}finally{wait(false)}
 }}>{busy?'查询中…':'联网核实'}</button>}
 {msg&&<small role="status">{msg}</small>}
 </div>
}

export function GradeRules({data,cycle,run,disabled,dirty,quick}:{data:Data;cycle:Cycle;run:Run;disabled:boolean;dirty?:(v:boolean)=>void;quick?:{slot:string;item:number;quality?:Facts['quality']|null}}){
 const rules=rulesOf(cycle)
 const [draft,edit]=useState<Draft>()
 const [recognized,show]=useState('')
 const [open,toggle]=useState(false)
 useLayoutEffect(()=>{if(draft){dirty?.(true);return ()=>dirty?.(false)}},[!!draft])
 const begin=(index=-1,group=false)=>{
   const row=rules[index]
   show('')
   edit({slot:row?.slot??quick?.slot??'weapon',group:row?!!row.quality:group,id:String(row?.item??quick?.item??''),grade:String(row?.grade??''),index,version:cycle.version})
 }
 const stale=draft&&draft.version!==cycle.version
 const duplicate=draft?rules.findIndex((r,i)=>i!==draft.index&&r.slot===draft.slot&&r.item===(draft.group?undefined:Number(draft.id))):-1
 const current=quick?rules.findIndex(r=>r.slot===quick.slot&&r.item===quick.item):-1
 const groupIndex=quick?rules.findIndex(r=>r.slot===quick.slot&&r.quality==='orange'):-1
 function save(next:GradeRule[],done:string){
   void run(async()=>{
     await api('/cycles/'+cycle.id+'/grade-rules','PUT',{version:cycle.version,rules:next})
     try{localStorage.setItem('jx3-grade-rules-change',JSON.stringify([cycle.id,Date.now()]))}catch{/* 版本校验仍由服务端执行 */}
   },done,()=>edit(undefined))
 }
 const rows=draft?[...Object.values(data.matrix?.cells??{}).flatMap(person=>Object.values(person).map(c=>c.equipment)),...[...(data.daily?.warehouse??[]),...(data.daily?.drops??[])].map(i=>i.equipment)].filter(e=>e&&e.equipment_type===draft.slot):[]
 const matched=rows.filter(e=>draft?.group?e?.quality==='orange'&&!rules.some((r,i)=>i!==draft.index&&r.slot===draft.slot&&r.item&&r.item===e.item_id):e?.item_id===Number(draft?.id))
 const change=(v:Partial<Draft>)=>{if(draft)edit({...draft,...v})}
 const button=(text:string,action:()=>void)=><button type="button" disabled={disabled||cycle.archived} onClick={action}>{text}</button>
 return <section className="eq-panel">
 {!draft&&quick&&<div className="eq-line">{button(current<0?'设置等效品级':'编辑等效品级',()=>begin(current))}
 {quick.quality==='orange'&&groupIndex<0&&button('设置同部位橙装',()=>begin(-1,true))}</div>}
 {!quick&&<button type="button" className="eq-toggle" aria-expanded={open} onClick={()=>toggle(!open)} disabled={!!draft}>特殊装备 · {rules.length} 条 <span>{open?'收起':'展开'}</span></button>}
 {open&&!quick&&<>
 <small>全部账号共用，指定装备优先。只影响比较，新周期不继承。</small>
 {rules.map((r,i)=><div className="eq-line" key={i}><b>{title(data,r.slot)} {r.item?'#'+r.item:'· 橙色'}</b><span>按 {r.grade} 品</span>{!draft&&<>
 {button('编辑',()=>begin(i))}{button('删除',()=>{if(confirm('删除「'+cycle.name+'」'+title(data,r.slot)+(r.item?' #'+r.item:' 橙色')+'规则？所有账号将重新按其余规则或真实品级比较。'))save(rules.filter((_,k)=>i!==k),'规则已删除')})}</>}</div>)}
 {!draft&&button('添加规则',()=>begin())}
 </>}
 {draft&&<div className="eq-editor" onKeyDown={e=>{if(e.key==='Enter')e.preventDefault()}}>
 <b>{cycle.name} · {draft.index<0?'新增':'编辑'}规则</b>
 <div className="eq-line">
 {!quick&&<label>匹配方式<select value={draft.group?'group':'single'} onChange={e=>change({group:e.target.value==='group'})}><option value="single">指定装备</option><option value="group">部位＋品质</option></select></label>}
 {quick?<b>{title(data,draft.slot)}</b>:<label>装备部位<select value={draft.slot} onChange={e=>{show('');change({slot:e.target.value,id:''})}}>{slots.map(k=><option key={k} value={k}>{title(data,k)}</option>)}</select></label>}
 {draft.group?<b>橙色</b>:quick?<span>#{quick.item}</span>:<label>装备编号<input inputMode="numeric" value={draft.id} onChange={e=>{show('');change({id:e.target.value})}}/></label>}
 <label>等效品级<input inputMode="numeric" value={draft.grade} onChange={e=>change({grade:e.target.value})}/></label>
 </div>
 {!draft.group&&!quick&&<><Lookup key={draft.slot} slot={draft.slot} id={draft.id} apply={x=>{change({id:String(x.id)});show(x.name+' · '+x.grade+' 品')}}/><small>{recognized||'手填编号请核对部位，无需联网也能保存'}</small></>}
 <small>{quick?'全部账号生效 · ':''}本账号匹配 {matched.length} 条 {matched[0]?.name} · 未关联 {rows.filter(x=>!x?.item_id&&!x?.quality).length} 条{draft.group?' · 包括往期同部位橙装':''}</small>
 {stale?<strong>周期已变化，请取消后重新核对</strong>:duplicate>=0?<strong>已有相同规则，请编辑原条目</strong>:null}
 <div className="eq-line"><button type="button" onClick={()=>edit(undefined)}>取消规则</button><button type="button" className="primary" disabled={disabled||cycle.archived||stale||duplicate>=0||!valid(draft.grade)||!draft.group&&!valid(draft.id)} onClick={()=>{
  const rule:GradeRule={slot:draft.slot,grade:Number(draft.grade),...(draft.group?{quality:'orange'}:{item:Number(draft.id)})}
  const next=rules.slice();next[draft.index<0?rules.length:draft.index]=rule
  save(next,'比较规则已更新')
 }}>保存规则</button></div>
 </div>}
 </section>
}
