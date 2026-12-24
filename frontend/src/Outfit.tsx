import React,{useEffect,useRef,useState} from 'react'
import {api} from './api'
import {requestId} from './requestId'
import {decodeMingyi,eligible,positions} from './mingyi'
import type {Data,Run,Character} from './types'
import './outfit.css'

type N=number|null
type Rules={initial:N;step:N;cap:N;sleeve:N;purple:N[];gold:N[];use:boolean[]}
type Fix={base?:N;refine?:N;enchant?:N;hole?:string}
type Cells=Record<string,{
  label:string;equipment:{name:string;actual_grade:N}|null;values:Record<string,N>;subtotal:N;gems:N[];
  holes:string[]|null;conflicts:string[];fix:Fix;raw:import('./mingyi').Item;enchant?:string;rainbow?:string
}>
type Summary={equipment_total:N;regular:N;naked:N;missing:string[];known_subtotal:number;rules:Rules;version:number;updated:string;imported:boolean;canUndo:boolean}
type Preview=Summary & {cells:Cells;token:string;warnings:string[];hits:number;enabled:boolean;matching:boolean;requests:number;lookups:number;unresolved:number;shared:number;cooling:number;saveable:number;changed:string[];replaced:boolean}
type Props={data:Data;character:Character;run:Run;pending:boolean;close:()=>void;dirty:(v:boolean)=>void;mode:string}

const labels=['宴席','小药一','小药二']
const msg=(x:unknown)=>x instanceof Error?x.message:String(x)
const show=(n:N)=>n??'待补'
const level=(n:N,r:Rules)=>n!=null&&r.step&&r.cap?Math.min(r.cap,Math.floor(n/r.step)):null
function value(n:N,r:Rules,details=false){
 const l=level(n,r)
 if(n==null)return '待补'
 if(l==null)return n+' · 层数待设'
 const extra=n-r.step!*r.cap!
 return <span className={extra>=0?'full-buff':''}>{l}层 · {n}{details&&(extra>=0?(extra?' · 溢出 '+extra:' · 已满'):' · 下层差 '+((l+1)*r.step!-n)+' · 满层差 '+(-extra))}</span>
}
export function Header({summary:s,open}:{summary:Summary;open:()=>void}){
 return s.imported?<button type="button" className="out-summary" onClick={open}>
  <span>裸　{value(s.naked,s.rules)}</span><span>常规 {value(s.regular,s.rules)}</span>
 </button>:<small>未导入</small>
}
function Totals({old,result:s}:{old?:Summary;result:Summary}){
 return <div className="out-totals">{(['naked','regular'] as const).map(k=><div key={k}>
  <b>{k==='naked'?'裸 Buff':'常规 Buff'}</b>
  {old?.imported&&<>{value(old[k],old.rules)} → </>}{value(s[k],s.rules,true)}
  {old?.imported&&s[k]!=null&&old[k]!=null&&s[k]!==old[k]&&<strong>（{s[k]!>old[k]! ? '+':''}{s[k]!-old[k]!}）</strong>}
 </div>)}<small>装备{ s.equipment_total==null?'已知小计 '+s.known_subtotal:s.equipment_total } · 初始 {show(s.rules.initial)}
 {s.missing.length>0&&' · 待补 '+s.missing.join('、')}
 {(s.rules.initial==null||!s.rules.step||!s.rules.cap||s.regular==null&&s.naked!=null)&&' · 请在装备周期设置体质与增益'}
 </small></div>
}
function NumberField({name,v,change,min=0}:{name:string;v?:N;change:(v:N)=>void;min?:number}){
 return <label>{name}<input type="number" min={min} max={2147483647} value={v??''} placeholder="未知" onChange={e=>change(e.target.value===''?null:Number(e.target.value))}/></label>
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
 return <details className="out-sim" onToggle={e=>{if(!e.currentTarget.open)set(s.rules.use)}}><summary>模拟消耗品 · 仅本次查看</summary>
 <SelectBuffs r={{...s.rules,use}} change={set}/><p>常规 {value(s.regular,s.rules)} → 模拟 {value(simulated,s.rules,true)}
 {delta!=null&&delta!==0&&<b>（{delta>0?'+':''}{delta} 体质）</b>}
 {vals.slice(1).includes(null)&&<small>请在装备周期补充所选增益</small>}　
 <button onClick={()=>set(s.rules.use)}>恢复常规</button></p></details>
}
function Fields({cell:c,v,set}:{cell:Cells[string];v:Fix;set:(v:Fix)=>void}){
 const gems=c.gems, simple=gems.length===1||gems.length>1&&gems.every(l=>l!=null&&l===gems[0])
 return <div className="out-fields">
 <NumberField name="基础体质" v={v.base} change={base=>set({...v,base})}/>
 <NumberField name="精炼增量" v={v.refine} change={refine=>set({...v,refine})}/>
 {c.raw.dwPermanentEnchantID>0&&(c.values.附魔==null||v.enchant!=null)&&<><NumberField name="永久附魔体质" v={v.enchant} change={enchant=>set({...v,enchant})}/><button type="button" onClick={()=>set({...v,enchant:0})}>不加体质</button></>}
 {c.raw.nPos!==6&&c.raw.nPos!==7&&(!c.holes||v.hole)&&<label>体质孔<select value={v.hole??''} onChange={e=>set({...v,hole:e.target.value||undefined})}>
 <option value="">自动 / 未知</option><option value="no">无体质孔</option>
 <option value="yes">{simple?'有体质孔':'有孔 · 孔序未知'}</option>
 {(!simple||v.hole&&Number(v.hole)>0)&&gems.map((g,i)=><option key={i} value={i+1}>第 {i+1} 孔 · {g==null?'待识别':g?g+'级':'未镶嵌'}</option>)}
 </select></label>}
 <button type="button" onClick={()=>set({})}>恢复自动</button>
 </div>
}

export function Outfit({data,character,run,pending,close,dirty,mode}:Props){
 const id=character.id, base='/accounts/'+data.accountId+'/characters/'+id+'/outfit/'
 const summary=data.matrix!.growth[id] as unknown as Summary
 const [code,setCode]=useState(''), [result,setResult]=useState<Preview|null>(null)
 const [online,setOnline]=useState(false),[enabled,setEnabled]=useState(false)
 const [busy,setBusy]=useState(false),[err,setErr]=useState(''),[all,setAll]=useState(mode!=='import')
 const [focus,setFocus]=useState(mode),[fixes,setFixes]=useState<Record<string,Fix>>({})
 const [stale,setStale]=useState(false)
 const seq=useRef(0)
 const modifying=mode==='import'
 const intent=useRef(requestId())
 const cells=result?.cells??data.matrix!.cells[id] as unknown as Cells
 useEffect(()=>{let ok=true;api<{enabled:boolean}>('/catalog/status').then(x=>{
   if(ok){setEnabled(x.enabled);setOnline(x.enabled&&localStorage.getItem('jx3-online26')!=='off')}
 }).catch(()=>{});return()=>{ok=false;seq.current++}},[])
 useEffect(()=>dirty(!!code||!!Object.keys(fixes).length||!!result?.changed.length),[code,fixes,result])
 async function prepare(text?:string,refresh?:string,net=online){
  const turn=++seq.current
  setErr('');setBusy(true);setResult(null);setStale(false);intent.current=requestId()
  try{
   let items
   if(text!=null){
    const parsed=await decodeMingyi(text)
    if(parsed.skipped.some(pos=>![0,1,23].includes(pos))||parsed.items.length!==12||parsed.items.some(x=>!eligible(x))||new Set(parsed.items.map(x=>x.nPos)).size!==12||parsed.items.filter(x=>positions[x.nPos]==='weapon').length!==1)
      throw new Error('配装不完整、武器有歧义或类型不支持。请重新导出完整 12 格，原套装未变。')
    items=parsed.items.map(({nPos,dwTabType,dwTabIndex,dwTabSubIndex,nStrengthLevel,nMaxStrengthLevel,dwPermanentEnchantID,dwTemporaryEnchantID,dwItemFEAEnchantID,aDiamondEnchant})=>({nPos,dwTabType,dwTabIndex,dwTabSubIndex,nStrengthLevel,nMaxStrengthLevel,dwPermanentEnchantID,dwTemporaryEnchantID,dwItemFEAEnchantID,aDiamondEnchant}))
   }
   if(turn!==seq.current)return
   const out=await api<Preview>(base+'preview','POST',{items,refresh,version:summary.version,cycle:data.cycleId,online:net})
   if(turn===seq.current){setResult(out);setFixes({});setAll(!modifying||!out.changed.length)}
  }catch(e){if(turn===seq.current)setErr(msg(e))}
  finally{if(turn===seq.current)setBusy(false)}
 }
 useEffect(()=>{if(!modifying&&summary.imported)void prepare(undefined,undefined,false)},[])
 function paste(text:string){
  if(Object.keys(fixes).length&&!confirm('换码将放弃当前补值，继续？'))return
  setStale(false);setCode(text);setFixes({});setErr('');seq.current++;setResult(null);setBusy(false)
  if(text.trim()&&!text.includes('\\_'))void prepare(text)
 }
 function update(slot:string,v:Fix){
  setFixes(old=>({...old,[slot]:v}));setStale(true);setErr('');intent.current=requestId()
 }
 useEffect(()=>{
  if(!stale||!result)return
  const turn=++seq.current
  const timer=setTimeout(async()=>{
   try{
    const out=await api<Preview>(base+'calculate','POST',{token:result.token,fixes})
    if(seq.current===turn){setResult(out);setStale(false)}
   }catch(e){if(seq.current===turn)setErr(msg(e))}
  },220)
  return()=>{clearTimeout(timer);seq.current++}
 },[fixes,stale,result])
 const changed=result?.changed??[]
 const cacheOnly=!!result&&!changed.length&&result.saveable>0
 const risks=result&&summary.imported?changed.filter(k=>{
  const was=(data.matrix!.cells[id] as unknown as Cells)[k],next=cells[k]
  return (was.equipment?.actual_grade??0)>(next.equipment?.actual_grade??0)||was.subtotal!=null&&next.subtotal==null
 }):[]
 const reset=()=>{dirty(false);close()}
 const titles=data.workspace.slots
 function apply(){
  if(!result||stale||busy||(!changed.length&&!cacheOnly))return
  if(cacheOnly){
   void run(()=>api(base+'apply','POST',{token:result.token,request_id:intent.current,fixes,cache_only:true}),'已补存本地资料，穿戴未变',reset)
   return
  }
  const drops=summary.imported&&(['naked','regular'] as const).some(k=>summary[k]!=null&&(result[k]==null||result[k]!<summary[k]!))
  const warnings=[risks.length?'降品或资料变为未知 · '+titles.filter(x=>risks.includes(x.key)).map(x=>x.name).join('、'):'',drops?'体质下降或无法计算':''].filter(Boolean)
  if(warnings.length&&!confirm(warnings.join('。')+'。仍然更新？'))return
  void run(()=>api(base+'apply','POST',{token:result.token,request_id:intent.current,fixes}),result.replaced?'整套已更新'+(result.missing.length?'，有待补资料':'')+'，可在角色详情撤销':'已更新体质资料',reset)
 }
 return <section className="outfit">
 <div className="out-tools"><b>{data.matrix!.account.name} / {character.name} · {data.workspace.cycles.find(c=>c.id===data.cycleId)?.name}</b>
 <label><input type="checkbox" disabled={!enabled||busy||pending} checked={online} onChange={e=>{
   const flag=e.target.checked;setOnline(flag);localStorage.setItem('jx3-online26',flag?'on':'off')
 }}/> {enabled?'魔盒 · 仅发送装备及附加编号（可见出口 IP）':'离线 · 本地资料'}</label>
 </div>
 {modifying?<><textarea aria-label="茗伊配装码" rows={2} value={code} maxLength={16384} disabled={pending}
  placeholder="在茗伊装备统计核对角色与套装页，粘贴完整配装码自动预览" onChange={e=>paste(e.target.value)}/>
 {code.includes('\\_')&&<button onClick={()=>paste(code.replaceAll('\\_','_'))}>移除下划线前的聊天转义并重试</button>}
 {code&&!busy&&!result&&!code.includes('\\_')&&<button onClick={()=>void prepare(code)}>重新解析</button>}</>:
 <div className="out-tools"><span>{summary.updated?'更新于 '+new Date(summary.updated).toLocaleString():'尚未导入'}</span>
 {summary.imported&&<button disabled={busy||pending||stale} onClick={()=>{if(!Object.keys(fixes).length||confirm('重新识别将放弃未保存补值，继续？'))void prepare(undefined,focus==='detail'?'all':focus)}}>重新识别{focus==='detail'?'整套':'该件'}</button>}
 {summary.canUndo&&<button className="danger" disabled={busy||pending} onClick={()=>{if(confirm('撤销 '+character.name+' 最近一次整套导入及之后的补值？首次导入将恢复为未导入。仓库与进度不变。'))
 void run(()=>api(base+'undo','POST',{version:summary.version,request_id:requestId()}),'已撤销整套导入',reset)}}>撤销最近导入</button>}</div>}
 {busy&&<p role="status">正在匹配装备与附加资料…</p>}
 {err&&<p role="alert" className="error message">{err}</p>}
 {result&&<>
 {result.warnings.length>0&&<div className="error">{result.warnings.join(' · ')}</div>}
 {stale?<p>正在核对补值…</p>:<Totals result={result} old={changed.length?summary:undefined}/>}
 {!modifying&&<Simulation s={result}/>}
 <div className="out-tools"><span>{changed.length?changed.length+' 个部位变化':'整套无变化'}{result.matching&&<> · {result.enabled?'本地命中 '+result.hits:'本地缓存未开启'} · 外查 {result.lookups} 个编号（{result.requests} 次请求）{result.shared>0&&' · 合并查询 '+result.shared}{result.unresolved>0&&' · 资料待识别 '+result.unresolved}</>}</span>
 <button onClick={()=>{setFocus('detail');setAll(!all)}}>{all?'只看变化与待补':'展开全部 12 格'}</button></div>
 {result.cooling>0&&<small role="status">{result.cooling} 个编号刚查过，暂未收录或资料不完整。10 分钟内跳过自动补查，可在角色详情主动重新识别。</small>}
 <div className="out-grid">
 {titles.map(({key:k,name})=>{
  const c=cells[k],raw=c.raw
  if(!raw||(!all&&!changed.includes(k)&&!c.conflicts.length&&c.subtotal!=null&&c.equipment?.actual_grade&&focus!==k))return null
  const f=fixes[k]??c.fix
  return <details key={k} open={focus===k||undefined} className={changed.includes(k)?'is-change':''}>
   <summary><b>{name}</b><span>{summary.imported&&changed.includes(k)?data.matrix!.cells[id][k].label+' → ':''}{c.label} {c.equipment?.name||'编号 '+raw.dwTabIndex}</span>
    <small>精炼 {raw.nStrengthLevel}/{raw.nMaxStrengthLevel}</small>
    <span>{c.subtotal==null?'待补':c.subtotal+' 体质'}</span><small>{c.conflicts.length?'补值有差异':'详情 / 补值'}</small></summary>
   <div className="out-detail">
    <div>{Object.entries(c.values).filter(([x])=>x!=='五彩石'||k==='weapon').map(([x,v])=>x+' '+show(v)).join('　')}</div>
    <small>#{raw.dwTabIndex}　{c.gems.map((l,i)=>'孔'+(i+1)+(c.holes?.[i]==='atVitalityBase'?' 体质':'')+' '+(l==null?'待识别':l?(raw.aDiamondEnchant[i]===6216?'七级·实测按六级':raw.aDiamondEnchant[i]===6214?'五级·效果待核实':l+'级'):'空')).join('　')}　{c.enchant|| (raw.dwPermanentEnchantID?'附魔 #'+raw.dwPermanentEnchantID:'无永久附魔')}　{c.rainbow}</small>
    {c.conflicts.length>0&&<strong>{c.conflicts.join('；')}。保留手填，清空对应项可恢复自动值。</strong>}
    <Fields cell={c} v={f} set={v=>update(k,v)}/>
    <small>仅在自动识别不完整时补值。精炼填括号内的体质增量，留空恢复自动。手填项优先，仅对本件生效。</small>
   </div>
  </details>
 })}
 </div>
 <div className="out-tools out-bottom"><small>{cacheOnly?'仅保存静态资料，不改变穿戴和撤销记录':result.replaced?'整套生效 · 不改变仓库及掉落':'资料变更不影响仓库和掉落'}</small>
 <button disabled={pending||busy||stale||(!changed.length&&!cacheOnly)} className="primary" onClick={apply}>{cacheOnly?'仅补存资料（'+result.saveable+' 条）':result.replaced?'确认整套更新':'保存资料'}</button></div>
 </>}
 </section>
}

export function BuffSettings({id,run,dirty}:{id:string;run:Run;dirty:(v:boolean)=>void}){
 const [r,set]=useState<Rules>(),[version,ver]=useState(0),[error,errorSet]=useState('')
 const path='/cycles/'+id+'/rules'
 useEffect(()=>{let active=true;api<{rules:Rules;version:number}>(path).then(x=>{if(active){set(x.rules);ver(x.version)}}).catch(e=>errorSet(msg(e)));return()=>{active=false}},[id])
 if(!r)return <p>{error||'读取中…'}</p>
 function patch(data:Partial<Rules>){set({...r!,...data});dirty(true)}
 return <form className="outfit rules" onSubmit={e=>{e.preventDefault()
 void run(()=>api(path,'PUT',{version,rules:r}),'周期体质规则已更新',()=>{ver(version+1);dirty(false)})}}>
 <div className="out-tools"><b>体质与增益 · 本周期共用</b><button type="button" onClick={()=>{if(confirm('使用已核实的本期参数？初始 18，每 96 点一层，100 层上限。金色留空。'))patch({initial:18,step:96,cap:100,sleeve:45,purple:[143,126,162],gold:[null,null,null],use:[false,false,false]})}}>填入本期已核实值</button></div>
 <div className="out-fields">{(['initial','step','cap','sleeve'] as const).map((k,i)=><NumberField key={k} name={['初始体质','每层体质','层数上限','袖气'][i]} min={i===1||i===2?1:0} v={r[k]} change={v=>patch({[k]:v})}/>)}</div>
 {(['purple','gold'] as const).map(k=><div className="out-fields" key={k}>{labels.map((name,i)=><NumberField key={i} name={(k==='gold'?'金色':'紫色')+name} v={r[k][i]} change={v=>patch({[k]:r[k].map((x,j)=>i===j?v:x)})}/>)}</div>)}
 <b>首页常规组合</b><SelectBuffs r={r} change={use=>patch({use})}/>
 <button className="primary">保存体质与增益</button>
 </form>
}

type Fact={key:string;missing:string[];updated:string;size:number;detail:{name:string;grade?:number;id:number}}
export function Library(){
 const [limit,more]=useState(80),[notice,notify]=useState('')
 const [data,set]=useState<{enabled:boolean;online:boolean;data:Fact[]}>(),[q,search]=useState(''),[error,fail]=useState(''),[busy,wait]=useState(false)
 async function load(action?:string,method?:string){
  wait(true);fail('');notify('')
  try{if(action){
    await api('/library/'+action,method)
    notify(method==='POST'?'已刷新该条资料，角色穿戴未变':action==='all'?'已清空资料库':'已删除本地资料')
   }
   set(await api('/library'))}catch(e){fail(msg(e))}finally{wait(false)}
 }
 useEffect(()=>{void load()},[])
 const kind=(key:string)=>({'6':'武器与暗器','7':'防具','8':'饰品','9':'附加'}[key.split(':')[1]]??'')
 const filtered=data?.data.filter(r=>(r.detail.name+r.detail.id+kind(r.key)).includes(q.trim()))??[]
 return <details className="outfit"><summary>个人装备资料库 · {data?.enabled?data.data.length+' 条，'+Math.ceil(data.data.reduce((n,x)=>n+x.size,0)/1024)+' KB':'未启用'}</summary>
 {error&&<p role="alert">{error}</p>}
 {notice&&<small role="status">{notice}</small>}
 {data?.enabled?<><p>仅保存在本机。SQLite 备份包含资料，JSON 不含。删除不改变已确认的穿戴。</p>
 <div className="out-tools"><input placeholder="名称、编号或类别" value={q} onChange={e=>search(e.target.value)}/>
 <button disabled={busy} className="danger" onClick={()=>confirm('清除全部本地资料？不删除角色与补值。')&&void load('all','DELETE')}>清空资料</button></div>
 {filtered.slice(0,limit).map(x=><div className="out-tools" key={x.key}><span>{kind(x.key)} · {x.detail.name} #{x.detail.id} {x.detail.grade}</span>{x.missing.length>0&&<small>待补 · {x.missing.join('、')}</small>}<small>{new Date(x.updated).toLocaleString()}</small>
 <button disabled={busy||!data.online} onClick={()=>void load(x.key+'/refresh','POST')}>刷新</button><button disabled={busy} onClick={()=>confirm('移除此条资料？')&&void load(x.key,'DELETE')}>删除</button></div> )}{filtered.length>limit&&<button onClick={()=>more(limit+80)}>显示更多</button>}</>:<p>本地缓存未开启。部署设置 JX3_PERSONAL_LIBRARY=1 并重建容器后生效。</p>}</details>
}
