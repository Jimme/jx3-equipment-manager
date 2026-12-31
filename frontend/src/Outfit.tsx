import {confirmRisk} from './Modal'
import {GradeRules,invalidateEquipment} from './GradeRules'
import {gradeText,type Quality} from './grades'
import React,{useLayoutEffect, useEffect,useRef,useState} from 'react'
import {api,ApiError} from './api'
import {requestId} from './requestId'
import {decodeMingyi,eligible,positions} from './mingyi'
import type {Data,Run,Character} from './types'
import './outfit.css'

type N=number|null
type Rules={initial:N;step:N;cap:N;sleeve:N;purple:N[];gold:N[];use:boolean[]}
type Fix={quality?:Quality;origin?:string;special?:true;base?:N;refine?:N;enchant?:N;hole?:string}
type Cells=Record<string,{
  status?:string;reasons?:string[];label:string;equipment:(Omit<import('./types').Template,'actual_grade'>&{actual_grade:N})|null;values:Record<string,N>;subtotal:N;gems:N[];
  holes:string[]|null;conflicts:string[];fix:Fix;raw:import('./mingyi').Item;enchant?:string;rainbow?:string
}>
type Summary={equipment_total:N;regular:N;naked:N;missing:string[];known_subtotal:number;rules:Rules;version:number;updated:string;imported:boolean;canUndo:boolean;undoInfo?:{first:boolean;slots:string[]}}
type Preview=Summary & {grade_revision:string;reused?:number;quality_missing?:boolean;refresh_note?:string;cells:Cells;token:string;warnings:string[];hits:number;enabled:boolean;matching:boolean;requests:number;lookups:number;unresolved:number;shared:number;cooling:number;saveable:number;changed:string[];replaced:boolean}
type Props={data:Data;character:Character;run:Run;pending:boolean;close:()=>void;cancel?:()=>void;dirty:(v:boolean)=>void;mode:string}

const labels=['宴席','小药一','小药二']
const msg=(x:unknown)=>x instanceof Error?x.message:String(x)
const show=(n:N|undefined)=>n??'待补'
const level=(n:N,r:Rules)=>n!=null&&r.step&&r.cap?Math.min(r.cap,Math.floor(n/r.step)):null
function value(n:N,r:Rules,details=false){
 const l=level(n,r)
 if(n==null)return '待补'
 if(l==null)return n+' · 层数待设'
 const extra=n-r.step!*r.cap!
 return <span className={extra>=0?'full-buff':''}>{l}层 · {n}{details&&(extra>=0?(extra?' · 溢出 '+extra:' · 已满'):' · 下层差 '+((l+1)*r.step!-n)+' · 满层差 '+(-extra))}</span>
}
function known(values:Record<string,N>){
 const total=Object.values(values).filter((v):v is number=>v!=null).reduce((n,v)=>n+v,0)
 return Object.values(values).some(v=>v!=null)?'已知 '+total:'待补'
}
export function Header({summary:s,open}:{summary:Summary;open:()=>void}){
 return s.imported?<button type="button" className="out-summary" onClick={open}>
  <span>裸 <b>{value(s.naked,s.rules)}</b></span><span>常规 <b>{value(s.regular,s.rules)}</b></span>
 </button>:<small>未导入</small>
}
function Totals({old,result:s}:{old?:Summary;result:Preview}){
 return <div className="out-totals">{(['naked','regular'] as const).map(k=><div key={k}>
  <b>{k==='naked'?'裸 Buff':'常规 Buff'}</b>
  {old?.imported&&(s[k]!=null||old[k]!=null)&&<>{value(old[k],old.rules)} → </>}{value(s[k],s.rules,true)}
  {old?.imported&&s[k]!=null&&old[k]!=null&&s[k]!==old[k]&&<strong>（{s[k]!>old[k]! ? '+':''}{s[k]!-old[k]!}）</strong>}
 </div>)}<small>{s.equipment_total==null?(Object.values(s.cells??{}).some(c=>Object.values(c.values??{}).some(v=>v!=null))?'装备已知小计 '+s.known_subtotal:'尚无可汇总数据'):'装备 '+s.equipment_total} · 初始 {show(s.rules.initial)}
 {s.missing.length>0&&' · '+s.missing.length+' 项体质待补'}
 {(s.rules.initial==null||!s.rules.step||!s.rules.cap||s.regular==null&&s.naked!=null)&&' · 请在设置 → 体质与增益补充参数'}
 </small></div>
}
type Difference={name:string;before:unknown;latest:unknown;local:unknown;useLatest:()=>void}
async function reconcile(rows:Difference[]){
 if(!rows.length)return true
 return new Promise<boolean>(resolve=>{
  const box=document.createElement('dialog')
  box.className='confirm-risk merge-review'
  box.setAttribute('aria-label','核对双方修改')
  const title=document.createElement('h3')
  title.textContent='核对双方修改 · '+rows.length+' 项'
  box.append(title)
  function action(text:string,onClick:()=>void){
   const button=document.createElement('button')
   button.textContent=text;button.type='button';button.onclick=onClick
   box.append(button)
   return button
  }
  const selections=rows.map(row=>{
   const label=document.createElement('label')
   label.textContent=row.name+' · 原值 '+row.before+' · 最新 '+row.latest+' · 草稿 '+row.local
   const choice=document.createElement('select')
   choice.add(new Option('请选择',''))
   choice.add(new Option('使用草稿','local'))
   choice.add(new Option('使用最新','remote'))
   choice.onchange=()=>{accept.disabled=selections.some(c=>!c.value)}
   label.append(choice);box.append(label)
   return choice
  })
  function choose(value:string){selections.forEach(c=>{c.value=value});accept.disabled=false}
  if(rows.length>1){
   action('全部用草稿',()=>choose('local'))
   action('全部用最新',()=>choose('remote'))
  }
  action('取消核对',()=>box.close())
  const accept=action('应用选择并核对',()=>box.close('应用选择并核对'))
  accept.disabled=true
  box.onclose=()=>{
   const accept=box.returnValue==='应用选择并核对'
   if(accept)selections.forEach((c,i)=>{if(c.value==='remote')rows[i].useLatest()})
   box.remove();resolve(accept)
  }
  document.body.append(box);box.showModal()
 })
}
const invalidNumber=(v?:N,min=0)=>v!=null&&(!Number.isInteger(v)||v<min||v>2147483647)
// Chromium exposes an unfinished number (e.g. "-") as an empty string too.
function numericInput(input:HTMLInputElement){
 return input.validity.badInput?NaN:input.value===''?null:input.valueAsNumber
}
function NumberField({name,v,change,min=0}:{name:string;v?:N;change:(v:N)=>void;min?:number}){
 const invalid=invalidNumber(v,min)
 return <label>{name}<input aria-label={name} data-field={name} aria-invalid={invalid} type="number" min={min} max={2147483647}
  value={v==null||Number.isNaN(v)?'':v} placeholder="未知" onInput={e=>change(numericInput(e.currentTarget))}/>
  {invalid&&<small className="error">请输入 {min} 至 2147483647 的整数</small>}</label>
}
function SelectBuffs({r,change}:{r:Rules;change:(v:boolean[])=>void}){
 return <div className="out-fields"><span>袖气 {show(r.sleeve)}</span>{labels.map((name,i)=><label key={i}>{name}
 <select value={+r.use[i]} onChange={e=>change(r.use.map((v,j)=>i===j?!!Number(e.target.value):v))}>
 <option value="0">紫 · {show(r.purple[i])}</option><option value="1">金 · {show(r.gold[i])}</option></select></label>)}</div>
}
function Simulation({s}:{s:Summary}){
 const [use,set]=useState(s.rules.use)
 const vals=[s.naked,s.rules.sleeve,...use.map((g,i)=>(g?s.rules.gold:s.rules.purple)[i])]
 const simulated=vals.includes(null)?null:(vals as number[]).reduce((a,b)=>a+b,0)
 const delta=simulated!=null&&s.regular!=null?simulated-s.regular:null
 return <details className="out-sim" onToggle={e=>{if(!e.currentTarget.open)set(s.rules.use)}}><summary>模拟消耗品 · 仅本次查看，收起即还原</summary>
 <SelectBuffs r={{...s.rules,use}} change={set}/><p>常规 {value(s.regular,s.rules)} → 模拟 {value(simulated,s.rules,true)}
 {delta!=null&&delta!==0&&<b>（{delta>0?'+':''}{delta} 体质）</b>}
 {vals.slice(1).includes(null)&&<small>请在装备周期补充所选增益</small>}　
 <button onClick={()=>set(s.rules.use)}>恢复常规</button></p></details>
}
function Fields({cell:c,v,set}:{cell:Cells[string];v:Fix;set:(v:Fix)=>void}){
 const gems=c.gems, simple=gems.length===1||gems.length>1&&gems.every(l=>l!=null&&l===gems[0])
 return <div className="out-fields">
 <NumberField name="基础体质" v={v.base} change={base=>set({...v,base})}/>
 {c.raw.nStrengthLevel===0?<span>未精炼 · 增量 0</span>:<NumberField name="精炼增量" v={v.refine} change={refine=>set({...v,refine})}/>}
 {c.raw.dwPermanentEnchantID>0&&(c.values.附魔==null||v.enchant!=null)&&<><NumberField name="永久附魔体质" v={v.enchant} change={enchant=>set({...v,enchant})}/><button type="button" onClick={()=>set({...v,enchant:0})}>不加体质</button></>}
 {c.raw.nPos!==6&&c.raw.nPos!==7&&(!c.holes||v.hole)&&<div className="socket-options" role="group" aria-label="体质孔">
 <b>体质孔</b>
 {[['','自动'],['no','无体质孔'],['yes',simple?'有体质孔':'有孔 · 孔序未知'],
  ...gems.map((g,i)=>[String(i+1),'第 '+(i+1)+' 孔 · '+(g==null?'待识别':g?g+'级':'未镶嵌')])
 ].map(([key,label])=><button type="button" key={key} aria-pressed={(v.hole??'')===key}
   onClick={()=>set({...v,hole:key||undefined})}>{label}</button>)}
 </div>}
 <button type="button" onClick={()=>set({})}>该件恢复自动</button>
 </div>
}

export function Outfit({data,character,run,pending,close,cancel,dirty,mode}:Props){
 const id=character.id, base='/accounts/'+data.accountId+'/characters/'+id+'/outfit/'
 const summary=data.matrix!.growth[id] as unknown as Summary
 const [code,setCode]=useState(''), [result,setResult]=useState<Preview|null>(null)
 const [online,setOnline]=useState(false),[enabled,setEnabled]=useState(false)
 const [busy,setBusy]=useState(false),[err,setErr]=useState(''),[all,setAll]=useState(mode!=='import')
 const [focus,setFocus]=useState(mode),[fixes,setFixes]=useState<Record<string,Fix>>({})
 const [stale,setStale]=useState(false)
 const [expired,expire]=useState(false)
 const [review,reviewNote]=useState('')
 const cycleName=data.workspace.cycles.find(c=>c.id===data.cycleId)?.name
 const target={cycle:data.cycleId,name:cycleName,version:summary.version,role:character.name,account:data.matrix!.account.name}
 const [previewTarget,pin]=useState(target)
 const oldPreview=expired || !!result&&(previewTarget.cycle!==target.cycle||previewTarget.version!==target.version)
 const scope=mode==='detail'?'all':mode
 const scopeLabel=scope==='all'?'整套':data.workspace.slots.find(x=>x.key===scope)?.name
 const seq=useRef(0)
 const [retry,recheck]=useState(0)
 const modifying=mode==='import'
 const detailsRef=useRef<HTMLDetailsElement|null>(null)
 const ready=!!result
 useEffect(()=>{
   if(!modifying&&ready&&mode!=='detail')detailsRef.current?.scrollIntoView({block:'nearest'})
 },[ready,mode,modifying])
 const originalFix=useRef<Record<string,Fix>>({})
 const modified=Object.entries(fixes).some(([slot,v])=>{
   const start=originalFix.current[slot]??{}
   return (Object.keys({...start,...v}) as (keyof Fix)[]).some(k=>(start[k]??null)!==(v[k]??null))
 })
 const invalid=data.workspace.slots.find(({key})=>{
   const f=fixes[key]
   return f&&[f.base,f.refine,f.enchant].some(invalidNumber)
 })
 const [checking,checkStatus]=useState(true)
 const [statusFailed,failStatus]=useState(false)
 const [statusRetry,retryStatus]=useState(0)
 const source=useRef<{refresh?:string;online:boolean;force_item:boolean;expected_item?:number}>({online:false,force_item:false})
 const intent=useRef(requestId())
 const [editingRule,setEditingRule]=useState('')
 const cells=result?.cells??data.matrix!.cells[id] as unknown as Cells
 useEffect(()=>{let ok=true;checkStatus(true);api<{enabled:boolean}>('/catalog/status').then(x=>{
   if(ok){failStatus(false);setEnabled(x.enabled);try{setOnline(x.enabled&&localStorage.getItem('jx3-online26')!=='off')}catch{setOnline(false)}}
 }).catch(()=>{if(ok){failStatus(true);setEnabled(false);setOnline(false)}}).finally(()=>{if(ok)checkStatus(false)});return()=>{ok=false}},[statusRetry])
 useEffect(()=>()=>{seq.current++},[])
 useLayoutEffect(()=>dirty(!!editingRule|| (!!code&&!result)||!!result?.changed.length||stale),[code,fixes,result,stale,editingRule])
 async function prepare(text?:string,refresh?:string,net=online,force=false){
  const turn=++seq.current
  pin(target);expire(false);reviewNote('');setErr('');setBusy(true);if(!refresh)setResult(null);setStale(false);intent.current=requestId()
  try{
   let items
   if(text!=null){
    const parsed=await decodeMingyi(text)
    if(parsed.skipped.some(pos=>![0,1,23].includes(pos))||parsed.items.length!==12||parsed.items.some(x=>!eligible(x))||new Set(parsed.items.map(x=>x.nPos)).size!==12||parsed.items.filter(x=>positions[x.nPos]==='weapon').length!==1)
      throw new Error('配装不完整、武器有歧义或类型不支持。请重新导出完整 12 格，原套装未变。')
    items=parsed.items.map(({nPos,dwTabType,dwTabIndex,dwTabSubIndex,nStrengthLevel,nMaxStrengthLevel,dwPermanentEnchantID,dwTemporaryEnchantID,dwItemFEAEnchantID,aDiamondEnchant})=>({nPos,dwTabType,dwTabIndex,dwTabSubIndex,nStrengthLevel,nMaxStrengthLevel,dwPermanentEnchantID,dwTemporaryEnchantID,dwItemFEAEnchantID,aDiamondEnchant}))
   }
   if(turn!==seq.current)return
   const query={refresh,force_item:force,online:net,expected_item:refresh&&refresh!=='all'?cells[refresh]?.raw.dwTabIndex:undefined}
   const out=await api<Preview>(base+'preview','POST',{items,...query,version:summary.version,cycle:data.cycleId})
   if(turn===seq.current){source.current=query;lastMissing.current=undefined;setLocated(false);originalFix.current=Object.fromEntries(Object.entries(out.cells).map(([k,c])=>[k,c.fix]))}
   if(turn===seq.current){setResult(out);setFixes({});setAll(!modifying&&mode==='detail')}
  }catch(e){if(turn===seq.current)setErr(msg(e)+(modified?'。原预览与未保存输入仍保留。':''))}
  finally{if(turn===seq.current)setBusy(false)}
 }
 const rulesNow=JSON.stringify([data.cycleId,data.workspace.cycles.find(x=>x.id===data.cycleId)?.grade_rules])
 const lastRules=useRef(rulesNow)
 useEffect(()=>{if(!modifying&&summary.imported)void prepare(undefined,undefined,false)},[])
 useEffect(()=>{
   if(busy)return
   if(result&&lastRules.current!==rulesNow&&result.grade_revision!==data.workspace.grade_revision){
     reviewNote('特殊装备规则已变，手填已保留。')
     setStale(true);recheck(x=>x+1)
   }
   lastRules.current=rulesNow
 },[rulesNow,busy])
 function paste(text:string){
  if(modified&&!confirm('换码将放弃当前补值，继续？'))return
  pin(target);expire(false);reviewNote('');setStale(false);setCode(text);setFixes({});setErr('');seq.current++;setResult(null);setBusy(false)
  if(text.trim()&&!text.includes('\\_'))void prepare(text)
 }
 function update(slot:string,v:Fix){
  setFixes(old=>({...old,[slot]:v}));setStale(true);setErr('');intent.current=requestId()
 }
 useEffect(()=>{
  if(!stale||!result||oldPreview||invalid)return
  const turn=++seq.current
  const timer=setTimeout(async()=>{
   try{
    const out=await api<Preview>(base+'calculate','POST',{token:result.token,fixes})
    if(seq.current===turn){setResult(out);setStale(false)}
    }catch(e){
    if(seq.current!==turn)return
    if(e instanceof ApiError&&e.status===422){
     setErr('补值不符合要求，请检查部位、孔序和体质数值')
    }else if(e instanceof ApiError&&e.status===409&&/未精炼时增量|孔序无效|无永久附魔|仅腰坠可填|无效的所属周期|部位无效/.test(e.message)){
     setErr('请修正补值 · '+e.message)
    }else if(e instanceof ApiError&&e.status===409){
     expire(true)
     void run(async()=>{throw e})
    }else setErr(msg(e))
   }
  },220)
  return()=>{clearTimeout(timer);seq.current++}
 },[fixes,stale,result,retry,oldPreview])
 async function rePreview(requery=false){
  if(!result||busy||pending)return
  if(previewTarget.cycle!==target.cycle&&!confirm('周期已由「'+previewTarget.name+'」切换为「'+target.name+'」，按新周期重新预览？不会直接保存。'))return
  let query=requery?{...source.current,online}:source.current
  const reuse=query.online&&!requery?result.token:undefined
  const turn=++seq.current
  setBusy(true);setErr('')
  try{
   const items=modifying?Object.values(result.cells).map(cell=>cell.raw):undefined
   let next:Preview|undefined
   const ok=await run(async()=>{
    const payload={items,...query,version:summary.version,cycle:data.cycleId}
    try{next=await api<Preview>(base+'preview','POST',{...payload,reuse_token:reuse,retry_token:requery?result.token:undefined})}
    catch(e){
      if(e instanceof ApiError&&e.status===410&&requery)expire(true)
      if(!(e instanceof ApiError)||e.status!==410||!reuse)throw e
      if(!confirm('原资料已失效。仅用本地资料重新核对并保留适用补值？取消保留原草稿。'))return
      query={...query,online:false,force_item:false}
      next=await api<Preview>(base+'preview','POST',{...payload,...query})
    }
   },'',undefined,false)
   if(!ok||!next||turn!==seq.current)return
   const differences:Difference[]=[]
   const kept:Record<string,Fix>={}
   const removed:string[]=[]
   for(const [slot,fix] of Object.entries(fixes)){
    if(JSON.stringify(next.cells[slot]?.raw)===JSON.stringify(result.cells[slot]?.raw)){
     const start=originalFix.current[slot]??{}, latest=next.cells[slot].fix??{}
     const merged={...latest}
     const labels:Record<keyof Fix,string>={base:'基础体质',refine:'精炼',quality:'品质',enchant:'附魔',hole:'孔序',special:'特殊附魔',origin:'周期'}
     for(const key of Object.keys(labels) as (keyof Fix)[]){
       if((start[key]??null)===(fix[key]??null))continue
       const display=(v:Fix)=>{
         const value=v[key]
         if(value==null)return '自动'
         if(key==='origin')return data.workspace.cycles.find(x=>x.id===v.origin)?.name??'未知周期'
         if(key==='hole')return value==='yes'?'有孔':value==='no'?'无孔':'第 '+value+' 孔'
         return value==='orange'?'橙色':value==='normal'?'普通':value===true?'不可沿用':String(value)
       }
       if((start[key]??null)!==(latest[key]??null)&&(fix[key]??null)!==(latest[key]??null))
         differences.push({name:(titles.find(x=>x.key===slot)?.name??slot)+' · '+labels[key],before:display(start),local:display(fix),latest:display(latest),useLatest:()=>Object.assign(merged,{[key]:latest[key]})})
       Object.assign(merged,{[key]:fix[key]})
     }
     kept[slot]=merged
    }
    else removed.push(data.workspace.slots.find(x=>x.key===slot)?.name??slot)
   }
   if(!await reconcile(differences)||turn!==seq.current)return
   if(removed.length&&!confirm(removed.join('、')+'装备已变化，无法沿用手填。放弃这些部位的输入并继续？'))return
   source.current=query
   reviewNote(Object.keys(kept).length?'已保留 '+Object.keys(kept).length+' 件手填，请核对。':'')
   intent.current=requestId()
   originalFix.current=Object.fromEntries(Object.entries(next.cells).map(([k,c])=>[k,c.fix]))
   pin(target);setFixes(kept);setResult(next);expire(false);setStale(Object.keys(kept).length>0)
  }finally{if(turn===seq.current)setBusy(false)}
 }
 async function submit(body:object){
  try{const saved=await api(base+'apply','POST',{...body,grade_revision:result?.grade_revision},result?.replaced?'整套更新':'补充资料');invalidateEquipment(true);return saved}
  catch(e){if(e instanceof ApiError&&e.message.includes('特殊装备规则已变')){setStale(true);recheck(x=>x+1)}
    else if(e instanceof ApiError&&e.status===409&&!e.message.includes('回执'))expire(true);throw e}
 }
 const changed=result?.changed??[]
 const reviewOrigin=(c:Cells[string])=>c.equipment?.comparison_basis==='pending'&&!!c.reasons?.includes('请核实装备品质')
 const needs=(c:Cells[string])=>!!c.raw&&(reviewOrigin(c)||c.subtotal==null||!c.equipment?.actual_grade||c.conflicts.length>0)
 const incomplete=result?Object.values(result.cells).filter(needs).length:0
 const filteredSlots=data.workspace.slots.filter(({key})=>changed.includes(key)||needs(cells[key])||focus===key||!!fixes[key])
 const overlap=changed.filter(k=>needs(cells[k])).length
 const cacheOnly=!!result&&!changed.length&&result.saveable>0
 const risks=result&&summary.imported?changed.filter(k=>{
  const was=(data.matrix!.cells[id] as unknown as Cells)[k],next=cells[k]
  return (was.equipment?.actual_grade??0)>(next.equipment?.actual_grade??0)||was.subtotal!=null&&(next.subtotal==null||next.subtotal<was.subtotal)
 }):[]
 const reset=()=>{dirty(false);close()}
 const titles=data.workspace.slots
 const lastMissing=useRef<string|undefined>(undefined)
 const [located,setLocated]=useState(false)
 function firstMissing(){
  const editable=titles.filter(({key})=>{
    const c=cells[key],v=c.values
    return needs(c)&&(v.基础==null||v.精炼==null||v.附魔==null||v.体质孔==null&&(!c.holes||c.fix.hole)||reviewOrigin(c)||c.conflicts.length)
  })
  const options=editable.length?editable:titles.filter(x=>needs(cells[x.key]))
  const next=options[(options.findIndex(x=>x.key===lastMissing.current)+1)%options.length]
  lastMissing.current=next?.key;setLocated(true)
  if(!editable.length)reviewNote('没有可直接补填的字段，请核对编号或重新识别。')
  const index=titles.findIndex(x=>x===next)
  if(index<0)return
  const slot=titles[index].key
  setFocus(slot)
  requestAnimationFrame(()=>{
   const detail=document.getElementById('outfit-'+slot) as HTMLDetailsElement|null
   if(!detail)return
   detail.open=true
   detail.scrollIntoView({block:'nearest'});
   const input=(name:string)=>detail.querySelector<HTMLInputElement>('.out-fields [data-field="'+name+'"]')
   const v=cells[slot].values
   const field=v.基础==null?input('基础体质'):v.精炼==null?input('精炼增量'):v.附魔==null?input('永久附魔体质'):
     v.体质孔==null&&detail.querySelector('.socket-options')?detail.querySelector<HTMLButtonElement>('.socket-options button'):
     reviewOrigin(cells[slot])?detail.querySelector<HTMLSelectElement>('.eq-line select'):detail.querySelector<HTMLElement>('.out-detail strong')
   ;(field??detail.querySelector('summary'))?.focus()
  })
 }
 async function apply(){
  if(!result||oldPreview||stale||busy||(!changed.length&&!cacheOnly))return
  if(cacheOnly){
   void run(()=>submit({token:result.token,request_id:intent.current,fixes,cache_only:true}),'已补存本地资料，穿戴未变',reset)
   return
  }
  const drops=summary.imported&&(['naked','regular'] as const).some(k=>summary[k]!=null&&(result[k]==null||result[k]!<summary[k]!))
  const warnings=risks.map(k=>{
   const was=(data.matrix!.cells[id] as unknown as Cells)[k],now=cells[k]
   const missing=Object.entries(now.values).filter(([,v])=>v==null).map(([k])=>k)
   if(now.equipment?.actual_grade==null)missing.unshift('品级')
   return titles.find(x=>x.key===k)?.name+' 品级 '+show(was.equipment?.actual_grade)+' → '+show(now.equipment?.actual_grade)+'，体质 '+show(was.subtotal)+' → '+show(now.subtotal)+(missing.length?'（'+missing.join('、')+'待核实）':'')
  })
  if(drops||risks.length)for(const k of ['naked','regular'] as const){
   warnings.push((k==='naked'?'裸':'常规')+'体质 '+show(summary[k])+' → '+show(result[k])+'，层数 '+show(level(summary[k],summary.rules))+' → '+show(level(result[k],result.rules)))
  }
  if(warnings.length&&!await confirmRisk(data.matrix!.account.name+' / '+character.name+' · '+warnings.join('\n')+'。仍然更新？','确认更新穿戴'))return
  void run(()=>submit({token:result.token,request_id:intent.current,fixes}),result.replaced?'整套已更新'+(result.missing.length?'，有待补资料':'')+'，可在角色详情撤销':'已更新体质资料',reset)
 }
 return <section className={modifying&&result?'outfit import-review':'outfit'}>
 <div className="out-tools outfit-target">
 {result&&<button type="button" disabled={busy||pending||stale||oldPreview||!!editingRule} onClick={()=>void run(async()=>{},'已核对当前规则')}>刷新规则</button>}{modifying&&result?<details><summary>{previewTarget.role} · 核对账号与周期</summary>{previewTarget.account} / {previewTarget.name}</details>:<b>{previewTarget.account} / {previewTarget.role} · {previewTarget.name}</b>}
 <label className="check"><input type="checkbox" disabled={!enabled||busy||pending||checking} checked={online} onChange={e=>{
   const flag=e.target.checked;setOnline(flag);try{localStorage.setItem('jx3-online26',flag?'on':'off')}catch{setErr('偏好无法保存，仅本次生效')}
 }}/> {checking?'读取联网状态中 · 暂用本地':statusFailed?'联网状态未知 · 暂用本地':enabled?'魔盒 · 仅发送装备及附加编号（可见出口 IP）':'离线 · 本地资料'}</label>
 {statusFailed&&<button onClick={()=>retryStatus(n=>n+1)}>重读联网状态</button>}
 {!modifying&&enabled&&<small>下次识别{scopeLabel} · {online?'缺项联网':'仅本地'}，单件联网刷新独立生效</small>}
 </div>
 {modifying?result?<div className="out-tools retry-strip">
 <small>{result.requests?'已联网 '+result.requests+' 次':result.shared?'合并查询':'无新请求'} · 下次{online?'缺项联网':'仅本地'}</small>
 {enabled&&online&&result.unresolved>0&&<button disabled={pending||busy||oldPreview||stale} onClick={()=>void rePreview(true)}>联网重查缺项（{result.unresolved}）</button>}<button disabled={pending||busy} onClick={()=>paste('')}>重新粘贴</button></div>:<><textarea aria-label="茗伊配装码" rows={2} value={code} maxLength={16384} disabled={pending}
  placeholder="在茗伊装备统计核对角色与套装页，粘贴完整配装码自动预览" onChange={e=>paste(e.target.value)}/>
 {code.includes('\\_')&&<button onClick={()=>paste(code.replaceAll('\\_','_'))}>移除下划线前的聊天转义并重试</button>}
 {code&&!busy&&!result&&!code.includes('\\_')&&<button onClick={()=>void prepare(code)}>重新解析</button>}</>:
 <div className="out-tools"><span>
{summary.updated?'更新于 '+new Date(summary.updated).toLocaleString():'尚未导入'}</span>
 {summary.imported&&<button disabled={busy||pending||stale||oldPreview} onClick={()=>{if(!modified||confirm('重新识别将放弃未保存补值，继续？'))void prepare(undefined,scope)}}>重新识别{scopeLabel}</button>}
 {summary.canUndo&&<details data-actions><summary>更多</summary><button className="danger" disabled={busy||pending} onClick={async()=>{if(await confirmRisk(data.matrix!.account.name+' · '+cycleName+' · 撤销 '+character.name+' 最近一次整套导入及之后的补值？'+(summary.undoInfo?.first?'首次导入将恢复为未导入。':'回到上一套，涉及 '+(summary.undoInfo?.slots.join('、')||'原穿戴')+'。')+'仓库与进度不变。'))
 void run(()=>api(base+'undo','POST',{version:summary.version,request_id:requestId()}),'已撤销整套导入',reset)}}>撤销最近导入</button></details>}</div>}
 {busy&&<p role="status">正在匹配装备与附加资料…</p>}
 {err&&<p role="alert" className="error message">{err}</p>}
 {result&&<>

 {result.refresh_note&&<p role="status">{result.refresh_note}</p>}
 {result.warnings.length>0&&<div className="error">{result.warnings.join(' · ')}</div>}
 {oldPreview?<div className="replacement-note" role="alert">原预览已失效{previewTarget.version!==target.version&&' · 穿戴快照已更新'}{previewTarget.cycle!==target.cycle&&' · 当前周期 '+cycleName}，手填已保留。
 <button disabled={busy||pending} onClick={()=>void rePreview()}>重新预览</button></div>:
 invalid?<p role="alert" className="error">{invalid.name} 补值有误，请修改标红数值<button onClick={()=>{const el=document.getElementById('outfit-'+invalid.key) as HTMLDetailsElement;if(el){el.open=true;el.querySelector<HTMLInputElement>('[aria-invalid=true]')?.focus()}}}>定位错误</button></p>:stale?/^(补值不符合|请修正补值)/.test(err)?null:err?<button disabled={busy||pending} onClick={()=>{setErr('');recheck(x=>x+1)}}>重试核对补值</button>:<p>正在核对补值…</p>:<Totals result={result} old={changed.length?summary:undefined}/>}
 {review&&<small role="status">{review}</small>}
 {!modifying&&!oldPreview&&!stale&&<Simulation s={result}/>}
 <div className="out-tools"><span>
 {Object.values(result.cells).some(reviewOrigin)&&<small>比较需核实品质 · {Object.entries(result.cells).filter(([,c])=>reviewOrigin(c)).map(([slot])=>data.workspace.slots.find(s=>s.key===slot)?.name??slot).join('、')}（展开对应部位核对）</small>}<b>{overlap&&overlap===incomplete&&overlap===changed.length?overlap+' 格变化且待补':(changed.length?changed.length+' 格变化':'整套无变化')+' · 待补 '+incomplete+' 格'}{risks.length>0?' · 风险 '+risks.length+' 格':''}</b>{result.matching&&<details className="match-info"><summary>识别详情</summary><small>{result.enabled?'本地命中 '+result.hits:'本地缓存未开启'} · 预览复用 {result.reused??0} · 外查 {result.lookups} 个编号（{result.requests} 次请求）{result.shared>0&&' · 合并查询 '+result.shared}{result.unresolved>0&&' · 资料待识别 '+result.unresolved}</small></details>}</span>
 {incomplete>0&&<button onClick={firstMissing}>{located?'定位下个待补':'定位首个待补'}</button>}
 {filteredSlots.length<titles.length&&<button onClick={()=>setAll(!all)}>{all?'只看变化与待补':'展开全部 12 格'}</button>}</div>

 {result.cooling>0&&<small role="status">{result.cooling} 个编号刚查过，暂未收录或资料不完整。10 分钟内暂停自动补查，手动重查仍受服务限流。</small>}
 <div className="out-grid">
 {titles.map(({key:k,name})=>{
  const c=cells[k],raw=c.raw
  if(!raw||(!all&&!changed.includes(k)&&!needs(c)&&focus!==k&&!fixes[k]))return null
  const f=fixes[k]??c.fix
  return <details id={'outfit-'+k} key={k} ref={mode===k?detailsRef:undefined} open={focus===k||undefined} className={changed.includes(k)?'is-change':''}>
   <summary><b>{name}</b><span>{c.equipment?.actual_grade!=null&&summary.imported&&changed.includes(k)&&data.matrix!.cells[id][k].label!==c.label?data.matrix!.cells[id][k].label+' → ':''}{stale?'比较待更新':c.equipment?.actual_grade==null&&c.equipment?.comparison_grade?'真品待识别 · 按 '+c.equipment.comparison_grade+' 比较':c.label} {c.equipment?.name||'编号 '+raw.dwTabIndex}</span>
    <small>精炼 {raw.nStrengthLevel}/{raw.nMaxStrengthLevel}</small>
    <span>{stale&&fixes[k]?(invalid?'待修正':err?'核对失败':'核对中'):c.subtotal==null?known(c.values):c.subtotal+' 体质'}</span><small>{reviewOrigin(c)?'核实品质':c.conflicts.length?'补值有差异':'详情 / 补值'}</small></summary>
   <div className="out-detail" inert={oldPreview||busy||pending}>
    <div>{stale&&fixes[k]?(invalid?'待修正':err?'核对失败，输入已保留':'正在核对…'):Object.entries(c.values).filter(([x])=>x!=='五彩石'||k==='weapon').map(([x,v])=>{
     const manual=({基础:f.base,精炼:f.refine,附魔:f.enchant,体质孔:f.hole} as Record<string,unknown>)[x]!=null
     return <span key={x}>{x} <b>{show(v)}</b> <small>{manual?'手填':v==null?'':'自动'}</small>　</span>
    })}</div>
    <small>#{raw.dwTabIndex}　{c.gems.map((l,i)=>'孔'+(i+1)+(c.holes?.[i]==='atVitalityBase'?' 体质':'')+' '+(l==null?'待识别':l?(raw.aDiamondEnchant[i]===6216?'七级·实测按六级':raw.aDiamondEnchant[i]===6214?'五级·效果待核实':l+'级'):'空')).join('　')}　{c.enchant|| (raw.dwPermanentEnchantID?'附魔 #'+raw.dwPermanentEnchantID:'无永久附魔')}　{c.rainbow}</small>
    {c.conflicts.length>0&&<strong tabIndex={-1}>{c.conflicts.join('；')}。保留手填，清空对应项可恢复自动值。</strong>}
    {!modifying&&enabled&&<button type="button" disabled={busy||pending||stale||oldPreview} onClick={()=>{if(!modified||confirm('联网刷新将放弃本次未保存补值，继续？'))void prepare(undefined,k,true,true)}}>联网刷新{name}编号 #{raw.dwTabIndex}</button>}
    {c.equipment&&<>
    <div className="eq-line"><label>装备品质<select value={f.quality??''} onChange={e=>update(k,{...f,quality:(e.target.value||undefined) as Quality|undefined})}>
      <option value="">自动{c.equipment.auto_quality?(c.equipment.auto_quality==='orange'?' · 橙色':' · 非橙'):''}</option><option value="orange">橙色</option><option value="normal">非橙色</option></select></label>
    <small>{stale?'比较待更新':gradeText(c.equipment)} · {cycleName}
      {c.equipment.quality_code!=null&&' · 自动码 '+c.equipment.quality_code}
      {c.equipment.previous_quality&&' · 原自动资料为'+(c.equipment.previous_quality==='orange'?'橙色':'非橙色')+'，请核实'}</small></div>
    {!modifying&&data.cycleId&&<GradeRules data={data} cycle={data.workspace.cycles.find(x=>x.id===data.cycleId)!} run={run} dirty={v=>setEditingRule(old=>v?k:old===k?'':old)} disabled={pending||busy||modified||stale||oldPreview||!!changed.length||!!editingRule&&editingRule!==k} quick={{slot:c.equipment.equipment_type,item:raw.dwTabIndex,quality:c.equipment.quality}}/>}
    </>}
    <Fields cell={c} v={f} set={v=>update(k,v)}/>
    <small>仅在自动识别不完整时补值。精炼填括号内的体质增量，留空恢复自动。手填项优先，仅对本件生效。</small>
   </div>
  </details>
 })}
 </div>
 <div className="out-tools out-bottom"><small>{cacheOnly?'仅保存静态资料，不改变穿戴和撤销记录':result.replaced?'整套生效 · 不改变仓库及掉落':'资料变更不影响仓库和掉落'}</small>
 <b>{character.name}</b>{modifying&&(changed.length||cacheOnly||stale?<button onClick={cancel}>取消导入</button>:<button className="primary" onClick={reset}>完成</button>)}{(changed.length>0||cacheOnly)&&<button disabled={pending||busy||stale||oldPreview} className="primary" onClick={apply}>{cacheOnly?'仅补存资料（'+result.saveable+' 条）':result.replaced?(summary.imported?'更新'+character.name+'的装备':'导入到'+character.name):'保存资料'}</button>}</div>
 </>}
 </section>
}

const basicKeys=['initial','step','cap','sleeve'] as const
const basicNames=['初始体质','每层体质','层数上限','袖气']
const sample=[18,96,100,45,143,126,162]
export function BuffSettings({id,name,archived,run,dirty}:{id:string;name:string;archived:boolean;run:Run;dirty:(v:boolean)=>void}){
 const [r,set]=useState<Rules>(),[version,ver]=useState(0),[error,errorSet]=useState('')
 const [saved,remember]=useState<Rules>(),[replace,allow]=useState<number[]>([])
 const [retry,retryRead]=useState(0)
 const [latest,review]=useState<{rules:Rules;version:number}>()
 const [conflict,flag]=useState(false)
 const path='/cycles/'+id+'/rules'
 useEffect(()=>{let active=true;api<{rules:Rules;version:number}>(path).then(x=>{if(active){errorSet('');if(conflict)review(x);else{set(x.rules);remember(x.rules);ver(x.version)}}}).catch(e=>{if(active)errorSet(msg(e))});return()=>{active=false}},[id,retry])
 const reload=<button type="button" onClick={()=>{review(undefined);errorSet('');retryRead(n=>n+1)}}>重读本周期</button>
 if(!r)return <p>{error||'读取中…'}{error&&reload}</p>
 const invalidRules=(v:Rules)=>[v.initial,v.step,v.cap,v.sleeve,...v.purple,...v.gold].some((n,i)=>invalidNumber(n,i===1||i===2?1:0))
 const changed=invalidRules(r)||JSON.stringify(saved)!==JSON.stringify(r)
 function patch(data:Partial<Rules>){
  const next={...r!,...data}
  set(next);dirty(invalidRules(next)||JSON.stringify(saved)!==JSON.stringify(next));allow([])
 }
 const flatten=(v:Rules)=>[v.initial,v.step,v.cap,v.sleeve,...v.purple,...v.gold,...v.use]
 const describe=(v:Rules,i:number)=>i>=10?(v.use[i-10]?'金色':'紫色'):flatten(v)[i]??'未知'
 async function mergeDraft(){
   if(!latest||!saved||!r)return
   const names=[...basicNames,...labels.map(x=>'紫色'+x),...labels.map(x=>'金色'+x),...labels.map(x=>x+'品质')]
   const prior=flatten(saved),remote=flatten(latest.rules)
   const differences:Difference[]=[]
   const values=flatten(r).map((v,i)=>{
     if(prior[i]===v)return remote[i]
     if(remote[i]===prior[i]||remote[i]===v)return v
     differences.push({name:names[i],before:describe(saved,i),local:describe(r,i),latest:describe(latest.rules,i),useLatest:()=>{values[i]=remote[i]}})
     return v
   })
   if(!await reconcile(differences))return
   const nums=values.slice(0,10) as N[]
   const merged:Rules={initial:nums[0],step:nums[1],cap:nums[2],sleeve:nums[3],purple:nums.slice(4,7),gold:nums.slice(7),use:values.slice(10) as boolean[]}
   set(merged);remember(latest.rules);ver(latest.version);flag(false);review(undefined);dirty(JSON.stringify(merged)!==JSON.stringify(latest.rules));allow([])
 }
 const current=[...basicKeys.map(k=>r[k]),...r.purple]
 const amounts=[r.sleeve,...r.use.map((gold,i)=>r[gold?'gold':'purple'][i])]
 const missing=['袖气',...labels].filter((_,i)=>amounts[i]==null)
 return <form className="buff-form" onSubmit={e=>{
   e.preventDefault()
   if(changed&&!archived&&!conflict&&!invalidRules(r))void run(async()=>{
     try{await api(path,'PUT',{version,rules:r})}
     catch(e){if(e instanceof ApiError&&e.status===409){flag(true);retryRead(n=>n+1)}throw e}
   },'周期体质规则已更新',()=>{ver(version+1);remember(r);dirty(false);allow([])})
 }}>
 {conflict&&<div className="replacement-note" role="alert">周期参数已变化，草稿保留。{error}{reload}
 {latest&&<>
   <p>最新值 → 草稿 · 未改字段自动沿用最新，双方都改时逐项选择</p>
   {[...basicNames,...labels.map(x=>'紫色'+x),...labels.map(x=>'金色'+x),...labels.map(x=>x+'品质')].map((title,i)=>{
     const field=(v:Rules)=>[v.initial,v.step,v.cap,v.sleeve,...v.purple,...v.gold,...v.use.map(x=>x?'金色':'紫色')][i]??'未知'
     return saved&&field(saved)!==field(r)&&field(saved)!==field(latest.rules)&&field(r)!==field(latest.rules)&&<div key={title}>{title} {field(latest.rules)} → {field(r)}</div>
   })}
   <button type="button" onClick={()=>{set(latest.rules);remember(latest.rules);ver(latest.version);flag(false);review(undefined);dirty(false);allow([])}}>采用最新</button>
   <button type="button" disabled={invalidRules(r)} onClick={mergeDraft}>保留草稿，核对后再保存</button>
 </>}</div>}
 {!archived&&<details className="reference"><summary>参考值</summary>
  <p>洛阳之战实测样本，仅补空白。其他周期请先核实，勾选才替换已有值。</p>
  {[...basicNames,...labels.map(x=>'紫色'+x)].map((label,i)=>
   <label className="check" key={label}><input type="checkbox" disabled={current[i]==null||current[i]===sample[i]}
    checked={current[i]==null||replace.includes(i)} onChange={e=>allow(e.target.checked?[...replace,i]:replace.filter(x=>x!==i))}/>
    {label}　{show(current[i])} → {sample[i]}</label>)}
  <button type="button" onClick={e=>{
    const [initial,step,cap,sleeve,...purple]=current.map((v,i)=>v==null||replace.includes(i)?sample[i]:v)
    patch({initial,step,cap,sleeve,purple})
    e.currentTarget.closest('details')!.open=false
  }}>填入草稿</button>
 </details>}
 <fieldset disabled={archived}>
  <div className="buff-basic">{basicKeys.map((k,i)=><NumberField key={k} name={basicNames[i]} min={i===1||i===2?1:0} v={r[k]} change={v=>patch({[k]:v})}/>)}</div>
  <div className="out-tools"><b>常规增益</b><small>每列选一种品质，未选数值不参与计算</small></div>
  <div className="buff-grid">
   <div><b>品质</b>{labels.map(label=><b key={label}>{label}</b>)}</div>
   {(['purple','gold'] as const).map(k=><div key={k} className={k}>
    <b>{k==='gold'?'金色':'紫色'}</b>
    {labels.map((label,i)=>{
     const quality=(k==='gold'?'金色':'紫色')+label
     return <div className="quality" key={quality}>
      <input type="radio" aria-label={'选用'+quality} name={'quality'+i} checked={r.use[i]===(k==='gold')} onChange={()=>patch({use:r.use.map((g,j)=>i===j?k==='gold':g)})}/>
      <input type="number" min={0} max={2147483647} aria-label={quality} aria-invalid={invalidNumber(r[k][i])} placeholder="待填" value={Number.isNaN(r[k][i])?'':r[k][i]??''}
       onInput={e=>patch({[k]:r[k].map((x,j)=>i===j?numericInput(e.currentTarget):x)})}/>
     </div>
    })}
   </div>)}
   <div><b>计入</b>{labels.map((label,i)=><b key={label}>{invalidNumber(amounts[i+1])?'无效':amounts[i+1]==null?'待补':'+'+amounts[i+1]}</b>)}</div>
  </div>
 </fieldset>
 {([...r.purple,...r.gold].some(v=>invalidNumber(v)))&&<small className="error">宴席和小药须为 0 至 2147483647 的整数，可留空待补。</small>}
 <div role="status" className="buff-sum"><b>常规增益合计</b>{amounts.some(v=>invalidNumber(v))?<span className="error">请先修正计入的增益</span>:missing.length?<span>待补 {missing.join('、')}</span>:<>
  <span>袖气 {amounts.join(' ＋ ')}</span><strong>+{(amounts as number[]).reduce((a,b)=>a+b,0)}</strong></>}</div>
 <div className="form-foot"><small>{name} · {archived?'归档只读':changed?'未保存':'全部角色共用'}</small>
 {!archived&&<><button type="button" disabled={!changed||conflict} onClick={()=>{set(saved);dirty(false);allow([])}}>取消</button>
 {invalidRules(r)&&<button type="button" onClick={e=>e.currentTarget.form?.querySelector<HTMLInputElement>('[aria-invalid=true]')?.focus()}>定位错误</button>}
 <button disabled={!changed||conflict||invalidRules(r)} className="primary">保存体质与增益</button></>}</div>
 </form>
}

type Fact={revision:string;key:string;missing:string[];updated:string;size:number;detail:{name:string;grade?:number;id:number}}
export function Library({run}:{run:Run}){
 const [problem,mark]=useState<{key:string;message:string}>()
 const [category,filter]=useState(''),[missing,only]=useState(false)
 const [limit,more]=useState(80),[notice,notify]=useState('')
 const [data,set]=useState<{revision:string;enabled:boolean;online:boolean;data:Fact[]}>(),[q,search]=useState(''),[error,fail]=useState(''),[busy,wait]=useState(false)
 async function load(action?:string,method?:string){
  wait(true);fail('');notify('')
  try{if(action){
    await api('/library/'+action+(method==='DELETE'?'?expected='+encodeURIComponent(action==='all'?data!.revision:data!.data.find(x=>x.key===action)!.revision):''),method);invalidateEquipment(true);mark(undefined)
    notify(method==='POST'?'已刷新该条资料，角色穿戴未变':action==='all'?'已清空资料库':'已删除本地资料')
   }
   try{set(await api('/library'))}catch(e){fail('列表读取失败，现有内容可能过期。'+msg(e))}}catch(e){
     if(method==='POST'&&action){
       mark({key:action.split('/')[0],message:msg(e)})
       try{set(await api('/library'))}catch{fail('结果未确认，请重读列表')}
     }else fail(msg(e))
   }finally{wait(false)}
 }
 useEffect(()=>{void load()},[])
 const kind=(key:string)=>({'6':'武器与暗器','7':'防具','8':'饰品','9':'附加'}[key.split(':')[1]]??'')
 const rows=(data?.data??[]).filter(r=>(!category||kind(r.key)===category)&&(r.detail.name+r.detail.id+kind(r.key)).includes(q.trim()))
 const filtered=rows.filter(r=>!missing||r.missing.length)
 const mutate=(key:string,method:string)=>void run(()=>load(key,method),'',undefined,false)
 return <section className="outfit library">
 {error&&<p role="alert">{error} <button disabled={busy} onClick={()=>void load()}>重试读取列表</button></p>}
 {notice&&<small role="status">{notice}</small>}
 <details className="hint"><summary>联网与保存范围</summary>联网查询与本地保存独立。停用缓存不会删除资料，清空只影响当前资料库，已确认穿戴和旧 SQLite 备份仍保留。外部许可期限未核实，查询冷却不代表保存期限。</details>
 {!data?busy?<p>读取中…</p>:null:!data.enabled?<p>本地缓存未开启。部署设置 JX3_PERSONAL_LIBRARY=1 并重建容器后生效。</p>:<>
 <div className="share-title"><b>共 {data.data.length} 条 · 约 {Math.ceil(data.data.reduce((n,x)=>n+x.size,0)/1024)} KB</b>
 <span>{data.online?'允许外查':'仅本地'}</span>
 <details data-actions><summary>管理缓存</summary><button disabled={busy||!data.data.length||!!error} className="danger" onClick={async()=>await confirmRisk('清除全库 '+data.data.length+' 条资料？包含筛选外的资料，不删除角色与补值。')&&mutate('all','DELETE')}>清空资料</button></details></div>
 <div className="catalog-filters">
 <input type="search" aria-label="搜索装备名或编号" placeholder="搜索装备名或编号" value={q} onChange={e=>{search(e.target.value);more(80)}}/>
 <select aria-label="资料类别" value={category} onChange={e=>{filter(e.target.value);more(80)}}>
 <option value="">全部类别</option>{['武器与暗器','防具','饰品','附加'].map(x=><option key={x}>{x}</option>)}</select>
 <button aria-pressed={!missing} onClick={()=>{only(false);more(80)}}>全部 {rows.length}</button>
 <button aria-pressed={missing} onClick={()=>{only(true);more(80)}}>待补 {rows.filter(x=>x.missing.length).length}</button></div>
 {!filtered.length?<small>{data.data.length?'没有匹配资料':'还没有缓存资料'}</small>:
 <div className="catalog-row list-head">{['名称与编号','类别','品级','资料状态','更新（上海）','操作'].map(x=><span key={x}>{x}</span>)}</div>}
 {filtered.slice(0,limit).map(x=><div className="catalog-row" key={x.key}>
 <b>{x.detail.name} #{x.detail.id}</b><span>{kind(x.key)}</span><span><span className="compact-caption">品级</span>{kind(x.key)==='附加'?'不适用':x.detail.grade??'未知'}</span>
 <span className={x.missing.length?'warn':'gain'}>{x.missing.length?'△ 待补 '+x.missing.map(m=>m==='孔'?'体质孔':m).join('、'):'✓ 完整'}{problem?.key===x.key&&<small role="alert">{problem.message} · 可单独刷新重试</small>}</span>
 <time>{new Date(x.updated).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}</time>
 <div className="button-row"><button disabled={busy||!data.online||!!error} onClick={()=>mutate(x.key+'/refresh','POST')}>刷新</button>
 <details data-actions><summary aria-label={x.detail.name+' 更多'}>更多</summary><button className="danger" disabled={busy||!!error} onClick={async()=>await confirmRisk('移除本地资料「'+x.detail.name+' #'+x.detail.id+'」？不影响已保存穿戴。')&&mutate(x.key,'DELETE')}>删除</button></details></div></div>)}
 {filtered.length>limit&&<button onClick={()=>more(limit+80)}>显示更多</button>}
 <small>保存在服务器 data 目录。刷新只更新本地资料，不改动角色装备。</small></>}
 </section>
}
