import {useState,useEffect,useLayoutEffect,useRef} from 'react'
import type {Data,Cycle,Run} from './types'
import {api} from './api'
import {kind,slots,rulesOf,type GradeRule,type Facts} from './grades'
import './grades.css'

export type Info={id:number;subtype:number;name:string;grade:number;socket?:boolean|null;green?:boolean|null;quality?:Facts['quality'];quality_code?:number;previous_quality?:string}
type Draft={manualId?:string;slot:string;id:string;group:boolean;grade:string;index:number;version:number;cycleId:string}
const valid=(v:string)=>/^\d+$/.test(v)&&Number(v)>0&&Number(v)<=2147483647
const title=(data:Data,slot:string)=>slot==='ring'?'戒指':data.workspace.slots.find(s=>s.key===slot)?.name??slot
let cached:Promise<Info[]>|undefined
const listeners=new Set<()=>void>()
export function invalidateEquipment(broadcast=false){
 cached=undefined
 listeners.forEach(f=>f())
 if(broadcast)try{localStorage.setItem('jx3-library-change',String(Date.now()))}catch{/* storage disabled */}
}
function localItems(){
 if(!cached){
   const task=api<Info[]>('/library/items').catch(e=>{if(cached===task)cached=undefined;throw e})
   cached=task
 }
 return cached
}
export function Lookup({data,slot,id,apply,anySlot=false,auto=false,shortcuts=[]}:{data:Data;slot:string;id:string;apply:(item:Info|{id:number;subtype?:undefined})=>void;anySlot?:boolean;auto?:boolean;shortcuts?:GradeRule[]}){
 const seq=useRef(0)
 const update=useRef(apply);update.current=apply
 const [open,toggle]=useState(anySlot),[term,search]=useState(''),[limit,more]=useState(8)
 const [list,set]=useState<Info[]>([]),[msg,note]=useState(''),[busy,wait]=useState(false),[epoch,bump]=useState(0)
 useEffect(()=>{note('');wait(false);return ()=>{seq.current++}},[id,slot,epoch,open])
 useEffect(()=>{
   const reset=()=>{set([]);seq.current++;bump(v=>v+1)}
   listeners.add(reset)
   return ()=>{listeners.delete(reset)}
 },[])
 useEffect(()=>{
   if(!open)return
   let live=true
   localItems().then(items=>{if(live)set(items.filter(x=>anySlot||slots[x.subtype]===slot))})
     .catch(()=>{if(live)note('本地资料不可用，仍可手填')})
   return ()=>{live=false}
 },[open,slot,epoch])
 const exact=list.filter(x=>x.id===Number(id))
 const unique=anySlot&&auto&&exact.length===1?exact[0]:undefined
 const recognized=useRef('')
 useEffect(()=>{
   const key=unique?unique.id+':'+unique.subtype:''
   if(unique&&recognized.current!==key)update.current(unique)
   recognized.current=key
 },[unique,id])
 const query=term.trim()||(anySlot?id:'')
 const filtered=list.filter(x=>!query||x.name?.includes(query)||String(x.id).includes(query))
 const rules=shortcuts.filter(r=>r.item&&(!query||String(r.item).includes(query)))
 async function shortcut(n:number){
   if(n===Number(id))return
   const turn=++seq.current
   let found:Info|undefined
   try{found=(await localItems()).find(x=>x.id===n&&slots[x.subtype]===slot)}catch{/* offline manual */}
   if(turn===seq.current)update.current(found??{id:n})
 }
 return <>
 {shortcuts.length>0&&<div className="eq-line">{rules.slice(0,open?limit:3).map(r=><button type="button" key={r.item} onClick={()=>void shortcut(r.item!)}>#{r.item} ≈{r.grade}</button>)}</div>}
 <div className="eq-lookup">
 {!anySlot&&<button type="button" aria-expanded={open} onClick={()=>toggle(!open)}>{open?'收起资料':shortcuts.length>3?'更多编号 / 个人资料':'选用个人资料'}</button>}
 {valid(id)&&<button type="button" disabled={busy} onClick={async()=>{
   wait(true);note('');const turn=++seq.current
   try{
    const values=await api<Info[]>('/catalog/lookup','POST',{kind:kind(slot),ids:[Number(id)]})
    if(seq.current!==turn)return
    const info=values.find(v=>v.id===Number(id)&&slots[v.subtype]===slot)
    if(!info)note('未找到对应部位，请核实编号')
    else {note(info.name+' · '+info.grade+' 品');update.current(info)}
   }catch(e){if(seq.current===turn)note(e instanceof Error?e.message:'联网失败，请手动确认')}finally{if(turn===seq.current)wait(false)}
 }}>{busy?'查询中…':'联网核实'}</button>}
 {open&&<><input className="eq-filter" type="search" aria-label="搜索个人资料" placeholder="按名称或编号找装备" value={term} onChange={e=>{search(e.target.value);more(8)}}/>
 {exact.length>1&&<small>多个部位同号，请选对应装备或手动核对部位</small>}
 {filtered.length>0?<select aria-label="选用个人资料" value="" onChange={e=>{const x=filtered[Number(e.target.value)];if(x&&e.target.value!==''){search('');note('');apply(x)}}}><option value="">本地匹配 {filtered.length} 条</option>{filtered.slice(0,limit).map((x,i)=><option key={x.subtype+':'+x.id} value={i}>{title(data,slots[x.subtype])} · {x.name} · {x.grade} 品 #{x.id}</option>)}</select>:<small>无本地匹配，可手填</small>}
 {Math.max(filtered.length,rules.length)>limit&&<button type="button" onClick={()=>more(limit+12)}>显示更多</button>}</>}
 {msg&&<small role="status">{msg}</small>}
 </div></>
}

type Entry={records?:number;equipment:Pick<import('./types').Template,'equipment_type'|'quality'|'item_id'|'name'> & {actual_grade:number|null};quantity:number}
function entries({matrix,daily}:Pick<Data,'matrix'|'daily'>):Entry[]{
 return [...Object.values(matrix?.cells??{}).flatMap(person=>Object.values(person).flatMap(c=>c.equipment?[{equipment:c.equipment,quantity:1}]:[])),...daily?.warehouse??[],...daily?.drops??[]]
}
function impact(rows:Entry[],before:GradeRule[],after:GradeRule[],selected:GradeRule,previous?:GradeRule){
 const concerned=rows.filter(({equipment:e})=>[selected,previous].some(r=>r?.slot===e.equipment_type))
 const index=(list:GradeRule[])=>new Map(list.map(r=>[r.slot+':'+(r.item??'orange'),r.grade]))
 const left=index(before),right=index(after)
 function explain({equipment:e}:Entry,map:ReturnType<typeof index>){
   const prefix=e.equipment_type+':'
   const single=e.item_id&&map.get(prefix+e.item_id),group=map.get(prefix+'orange')
   if(single)return '指定 '+single
   if(group&&e.quality==='orange')return '整类 '+group
   if(group&&e.item_id&&!e.quality&&group!==e.actual_grade)return '品质待核实'
   return '真实 '+(e.actual_grade??'待识别')
 }
 const changed=concerned.filter(x=>explain(x,left)!==explain(x,right))
 const count=(items:Entry[])=>items.reduce((n,x)=>n+(x.records??1),0)
 const unlinked=count(concerned.filter(x=>!x.equipment.item_id&&!x.equipment.quality))
 const pending=count(concerned.filter(x=>explain(x,right)==='品质待核实'))
 const example=changed.slice(0,2).map(x=>(x.equipment.name||'#'+(x.equipment.item_id??'未关联'))+' '+explain(x,left)+' → '+explain(x,right)).join('、')
 return '影响 '+count(changed)+' 条 / '+changed.reduce((n,x)=>n+x.quantity,0)+' 件 · 未关联 '+unlinked+' 条 · 待核实 '+pending+' 条'+(example?'。'+example:'')
}

export function GradeRules({data,cycle,run,disabled,dirty,modified,quick}:{data:Data;cycle:Cycle;run:Run;disabled:boolean;dirty?:(v:boolean)=>void;modified?:(v:boolean)=>void;quick?:{slot:string;item:number;quality?:Facts['quality']|null}}){
 const rules=rulesOf(cycle)
 const [draft,edit]=useState<Draft>()
 const [recognized,show]=useState('')
 const [open,toggle]=useState(false)
 useLayoutEffect(()=>{if(draft){dirty?.(true);return ()=>dirty?.(false)}},[!!draft])
 const manual=useRef('weapon')
 const begin=(index=-1,group=false)=>{
   const row=rules[index]
   report.current++;prior.current=document.activeElement as HTMLElement;show('');notify('');include(undefined)
   if(!quick&&row&&draft){search(String(row.item??title(data,row.slot)+' 橙色'));more(10);panel.current?.querySelector<HTMLInputElement>('.eq-editor input:last-of-type')?.focus()}
   manual.current=row?.slot??quick?.slot??'weapon'
   edit({slot:row?.slot??quick?.slot??'weapon',group:row?!!row.quality:group,id:String(row?.item??quick?.item??''),grade:String(row?.grade??''),index,version:cycle.version,cycleId:cycle.id})
 }
 const stale=draft&&(draft.version!==cycle.version||draft.cycleId!==cycle.id)
 const duplicate=draft?rules.findIndex((r,i)=>i!==draft.index&&r.slot===draft.slot&&r.item===(draft.group?undefined:Number(draft.id))):-1
 const current=quick?rules.findIndex(r=>r.slot===quick.slot&&r.item===quick.item):-1
 const groupIndex=quick?rules.findIndex(r=>r.slot===quick.slot&&r.quality==='orange'):-1
 function save(next:GradeRule[],done:string,after?:()=>void){
   void run(async()=>{
     await api('/cycles/'+cycle.id+'/grade-rules','PUT',{version:cycle.version,rules:next})
     try{localStorage.setItem('jx3-grade-rules-change',JSON.stringify([cycle.id,Date.now()]))}catch{/* 版本校验仍由服务端执行 */}
   },done,()=>{edit(undefined);after?.()}).then(ok=>{if(!ok)notify("未保存，请核对周期版本或重试")})
 }
 const [filter,search]=useState(''),[limit,more]=useState(10)
 const report=useRef(0)
 const [others,include]=useState<Entry[]>(),[notice,notify]=useState('')
 const panel=useRef<HTMLElement>(null)
 const prior=useRef<HTMLElement|null>(null)
 const Editor=quick?'dialog':'div'
 useLayoutEffect(()=>{
   if(!draft)return
   const box=panel.current?.querySelector<HTMLDialogElement>('dialog.eq-dialog')
   const cancel=(e:Event)=>{e.preventDefault();e.stopPropagation();panel.current?.querySelector<HTMLButtonElement>('.eq-cancel')?.click()}
   box?.addEventListener('cancel',cancel)
   if(quick)box?.showModal()
   const input=panel.current?.querySelector<HTMLInputElement>('.eq-editor input')
   input?.focus()
   return ()=>{report.current++;box?.removeEventListener('cancel',cancel);box?.close();requestAnimationFrame(()=>{if(prior.current?.isConnected)prior.current.focus()
     else panel.current?.querySelector<HTMLElement>('.eq-line button,.eq-toggle')?.focus()})}
 },[!!draft])
 const selected:GradeRule=draft?{slot:draft.slot,grade:Number(draft.grade),...(draft.group?{quality:'orange'}:{item:Number(draft.id)})}:{slot:'',grade:0}
 const existing=draft?rules[draft.index]:undefined
 const same=existing&&existing.slot===selected.slot&&existing.item===selected.item&&existing.grade===selected.grade
 const next=rules.slice()
 if(draft)next[draft.index<0?rules.length:draft.index]=selected
 const visible=draft||!open?[]:rules.map((r,i)=>({r,i})).filter(({r})=>(title(data,r.slot)+' '+(r.item??'橙色')+' '+r.grade).includes(filter.trim()))
 const rows=draft?(others??entries(data)):[]
 const problem=!draft?'':stale?'周期已变化，请取消后重新核对':duplicate>=0?'已有相同规则':next.length>1000?'已达 1000 条，请先删除旧规则':!draft.group&&!valid(draft.id)?'请填装备编号（1～2147483647）':!valid(draft.grade)?'请填等效品级（1～2147483647）':''
 const unsaved=!!draft&&!same&&!(draft.index<0&&!draft.grade&&(!draft.id||quick))
 useLayoutEffect(()=>{modified?.(unsaved);return ()=>modified?.(false)},[modified,unsaved])
 const discard=()=>{if(!disabled&&(!unsaved||confirm('放弃这份规则草稿？')))edit(undefined)}
 const change=(v:Partial<Draft>)=>{if(draft){report.current++;include(undefined);notify("");edit({...draft,...v})}}
 const button=(text:string,action:()=>void)=><button type="button" disabled={disabled||cycle.archived} onClick={action}>{text}</button>
 return <section ref={panel} className="eq-panel">
 {quick&&!draft&&disabled&&<small>请先完成或取消当前编辑</small>}
 {!draft&&quick&&<div className="eq-line">{button(current<0?'设置等效品级':'编辑等效品级',()=>begin(current))}
 {quick.quality==='orange'&&groupIndex<0&&button('设置同部位橙装',()=>begin(-1,true))}</div>}
 {!quick&&<button type="button" className="eq-toggle" aria-expanded={open} onClick={()=>toggle(!open)} disabled={!!draft}>特殊装备 · {rules.length} 条 <span>{open?'收起':'展开'}</span></button>}
 {open&&!quick&&<>
 {!draft&&<small>全部账号共用，指定装备优先。只影响比较，新周期不继承。</small>}
 {!draft&&<>
 <div className="eq-line">{button('添加规则',()=>begin())}{rules.length>5&&<input type="search" className="eq-filter" placeholder="部位、编号或品级" aria-label="筛选规则" value={filter} onChange={e=>{search(e.target.value);more(10)}}/>}</div>
 {visible.slice(0,limit).map(({r,i},index)=><div className="eq-line eq-row" key={r.slot+':'+r.item}><b>{title(data,r.slot)} {r.item?'#'+r.item:'· 橙色'}</b><span>按 {r.grade} 品</span>
 {button('编辑',()=>begin(i))}{button('删除',()=>{
   const remaining=rules.filter((_,k)=>i!==k)
   const fallback=r.item&&remaining.find(x=>x.slot===r.slot&&x.quality)
   if(confirm('删除「'+cycle.name+'」'+title(data,r.slot)+(r.item?' #'+r.item:' 橙色')+'规则？全部账号生效。'+(fallback?'已确认橙色按 '+fallback.grade+' 品，其余按真实品级或待核实。':'未命中其他指定规则时按真实品级。')+'\n当前账号 · '+impact(entries(data),rules,remaining,r))){
     save(remaining,'规则已删除',()=>requestAnimationFrame(()=>{const buttons=panel.current?.querySelectorAll<HTMLElement>('.eq-row button:first-of-type')
       ;(buttons?.[Math.min(index,buttons.length-1)]??panel.current?.querySelector<HTMLElement>('.eq-line button'))?.focus()}))
   }
 })}</div>)}
 {visible.length>limit&&button('显示更多规则',()=>more(limit+20))}
 </>}
 </>}
 {draft&&<Editor className={quick?'eq-dialog':'eq-inline'} aria-label="编辑比较规则" onKeyDown={e=>{
   if(e.key==='Enter'&&e.target instanceof HTMLInputElement&&!e.nativeEvent.isComposing)e.preventDefault()
   if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.preventDefault();e.stopPropagation();if(!e.repeat)discard()}
 }}><div className="eq-editor">
 <b className="rule-title">{cycle.name} · {title(data,draft.slot)} · {draft.index<0?'新增':'编辑'}规则</b>
 <div className="eq-line">
 {!quick&&<label>匹配方式<select value={draft.group?'group':'single'} onChange={e=>(show(''),change({group:e.target.value==='group',slot:manual.current}))}><option value="single">指定装备</option><option value="group">部位＋品质</option></select></label>}
 {quick?null:<label>装备部位<select value={draft.slot} onChange={e=>{show('');manual.current=e.target.value;change({slot:e.target.value,manualId:draft.id})}}>{slots.map(k=><option key={k} value={k}>{title(data,k)}</option>)}</select></label>}
 {draft.group?<b>橙色</b>:quick?<span>#{quick.item}</span>:<label>装备编号<input inputMode="numeric" value={draft.id} onChange={e=>{show('');change({id:e.target.value,slot:manual.current,manualId:undefined})}}/></label>}
 <label>等效品级<input inputMode="numeric" value={draft.grade} onChange={e=>change({grade:e.target.value})}/></label>
 </div>
 {!draft.group&&!quick&&<><Lookup data={data} anySlot auto={draft.manualId!==draft.id&&(draft.index<0||existing?.item!==Number(draft.id))} slot={draft.slot} id={draft.id} apply={x=>{if(x.subtype!=null){change({slot:slots[x.subtype],id:String(x.id)});show(x.name+' · '+x.grade+' 品 · '+title(data,slots[x.subtype]))}}}/><small>{recognized||'核对部位和编号即可保存'}</small></>}
 <small>全部账号生效 · {cycle.id!==data.cycleId?'按所选周期模拟现有装备':'当前周期'}{draft.group?' · 含往期同部位橙装':''}</small>
 {!problem&&<small>{others?'所有启用账号':'当前账号'} · {impact(rows,rules,next,selected,existing)}</small>}
 {!others&&data.workspace.accounts.some(a=>!a.archived&&a.id!==data.accountId)&&button('查看全部启用账号影响',async()=>{
   const task=++report.current
   notify('正在汇总…')
   try{
     const result=await api<{rows:Entry[];at:string}>('/cycles/'+cycle.id+'/grade-impact?version='+cycle.version+'&slot='+draft.slot+'&previous='+(existing?.slot??''))
     if(task===report.current){include(result.rows);notify('汇总时间 '+new Date(result.at).toLocaleTimeString())}
   }catch{if(task===report.current)notify('读取失败或周期已变化，仍显示本账号')}
 })}
 {problem&&<small role="status">{problem}</small>}{duplicate>=0&&!stale&&button('编辑原条目',()=>{if(confirm('放弃当前草稿并定位已有规则？'))begin(duplicate)})}
 {notice&&<small role="alert">{notice}</small>}
 <div className="eq-line"><button className="eq-cancel" type="button" disabled={disabled} onClick={discard}>取消规则</button><button type="button" className="primary" disabled={disabled||cycle.archived||!!problem||same} onClick={()=>save(next,'比较规则已更新')}>保存规则</button></div>
 </div></Editor>}
 </section>
}
