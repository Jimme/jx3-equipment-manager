import {StoneReference} from './Pendant'
import './wishlist.css';
import {choiceSummary} from './ChoicesFields'
import { useEffect, useMemo, useRef, useState } from 'react';
import { allocate, assess, matches as meets, characterLabels, requirements, shareText, type Need, type Format, type Rule } from './wishlist';
import type { Data, InventoryItem } from './types';

function readRules(key: string): Record<string, Rule>|null {
  try {
    const value: Record<string, Rule> = JSON.parse(localStorage.getItem(key) || '{}');
    return Object.fromEntries(Object.entries(value).filter(([, r]) =>
      Number.isInteger(r?.grade) && r.grade>0 && r.grade<=2147483647 &&
      typeof r.socket === 'boolean' && typeof r.green === 'boolean'));
  } catch { return null; }
}

export function Wishlist({ targetDirty, data, refresh, pending, error }: {
  targetDirty?:boolean; data: Data; refresh: () => Promise<boolean>; pending: boolean; error: string;
}) {
  const key = 'jx3-wishlist-1:' + data.accountId;
  const people = characterLabels(data);
  const defaults = {grade:data.matrix!.account.target_grade ?? 0,socket:true,green:true};
  const [initial]=useState(()=>readRules(key))
  const [saved,setSaved]=useState(initial??{})
  const [failed,setFailed]=useState(!initial)
  // Only overlay fields changed locally since the last successful write.
  const pendingRules=useRef(new Map<string,{base:Rule;value?:Rule}>())
  const [collisions,markCollisions]=useState<Record<string,Rule>>({})
  function overlay(remote:Record<string,Rule>){
    const next={...remote}, conflicts:Record<string,Rule>={}
    for(const [id,{base,value}] of pendingRules.current){
      const current=remote[id]??defaults, local=value??defaults
      const merged={...current}
      for(const k of ['grade','socket','green'] as const){
        if(value&&local[k]===base[k])continue
        if(current[k]!==base[k]&&current[k]!==local[k])conflicts[id]=current
        Object.assign(merged,{[k]:local[k]})
      }
      if(value)next[id]=merged
      else delete next[id]
    }
    markCollisions(conflicts)
    return {next,conflicts}
  }
  function syncRules(){
    const remote=readRules(key)
    if(!remote){setFailed(true);return}
    setSaved(overlay(remote).next)
    setFailed(pendingRules.current.size>0)
  }
  function resolveLocal(id:string,keep:boolean){
    const remote=readRules(key)
    if(!remote)return
    const latest=remote[id]??defaults
    if(JSON.stringify(latest)!==JSON.stringify(collisions[id])){syncRules();return}
    if(keep)pendingRules.current.set(id,{base:latest,value:saved[id]})
    else pendingRules.current.delete(id)
    discard([id]);syncRules()
  }
  const [uniform, setUniform] = useState(defaults);
  const [customUniform,customize]=useState(false)
  useEffect(()=>{if(!customUniform)setUniform(defaults)},[defaults.grade,customUniform])
  const [ids, setIds] = useState(() => people.filter(p=>p.imported).map(p => p.id));
  useEffect(()=>{
    const active=new Set(data.matrix!.characters.map(p=>p.id))
    setIds(old=>old.every(id=>active.has(id))?old:old.filter(id=>active.has(id)))
  },[data.matrix])
  const [waive, setWaive] = useState(true);
  const [refs,setRefs]=useState<Record<string,{key:string;value:string}>>({})
  const stoneKey=(id:string)=>JSON.stringify([data.cycleId,data.matrix!.cells[id]?.pendant?.raw,data.matrix!.cells[id]?.pendant?.equipment])
  const stones=useMemo<Record<string,string>>(()=>Object.fromEntries(Object.entries(refs).filter(([id,r])=>stoneKey(id)===r.key).map(([id,r])=>[id,r.value])),[refs,data.matrix,data.cycleId])
  const [stoneReset,showReset]=useState(false)
  useEffect(()=>{
    if(Object.keys(stones).length!==Object.keys(refs).length){
      setRefs(Object.fromEntries(Object.keys(stones).map(id=>[id,refs[id]])));showReset(true)
    }
  },[stones,refs])
  const [drafts,setDrafts]=useState<Record<string,{value:string;base:number}>>({})
  const [showFull,full]=useState(false)
  const [explanations,explain]=useState<Set<string>>(new Set())
  const [opened,setOpened]=useState(false)
  const [jump,setJump]=useState(false)
  const lastRow=useRef('')
  useEffect(()=>{
    const sync=(event:StorageEvent)=>{if(event.key===key||event.key===null)syncRules()}
    window.addEventListener('storage',sync)
    return ()=>window.removeEventListener('storage',sync)
  },[key,defaults.grade])
  const reviewBox=useRef<HTMLDetailsElement>(null)
  const [stock, setStock] = useState(true);
  const [drops, setDrops] = useState(false);
  const [expanded,expand]=useState("")
  const [editing,edit]=useState<string>()
  const [excluded, setExcluded] = useState<string[]>([]);
  const [format, setFormat] = useState<Format>('角色');
  const [short, setShort] = useState(false);
  const [notice, setNotice] = useState<{ text: string; message: string }>();
  const preview = useRef<HTMLTextAreaElement>(null);
  const [partial,setPartial]=useState<Record<string,Partial<Rule>>>({})
  const rule = (id: string) => ({...(saved[id]??defaults),...partial[id]});
  const valid = (r:Rule) => Number.isInteger(r.grade) && r.grade>0 && r.grade<=2147483647;
  const selected = people.filter(p => ids.includes(p.id));
  const absent=selected.filter(p=>!p.imported).length
  const missing = selected.filter(p => p.imported&&!valid(rule(p.id)));
  const conflicts=people.filter(({id,imported})=>imported&&drafts[id]&&drafts[id].base!==rule(id).grade&&Number(drafts[id].value)!==rule(id).grade)
  const locked=(id:string)=>!!collisions[id]||conflicts.some(p=>p.id===id)
  const conflict=selected.some(p=>locked(p.id))
  const draft=selected.find(p=>p.imported&&drafts[p.id]&&!valid({...defaults,grade:Number(drafts[p.id].value)}))
  const invalidDraft=!!draft
  const blocked = conflict?'另一页修改了此角色的标准，请先核对草稿':draft?draft.name+' 请填写有效品级':pending ? '正在更新…' : error || (!people.some(p=>p.imported)?'请先用茗伊码导入角色装备':!selected.length ? '请先选择角色' : absent===selected.length?'所选角色均未导入，请先导入装备':
    missing.length ? missing.map(p => p.name).join('、') + ' 请设置有效品级' : '');
  const { rules, needs, unknown, uncertain } = useMemo(() => {
    const rules = Object.fromEntries(selected.filter(p => !p.imported||valid(rule(p.id))).map(p => [p.id, rule(p.id)]));
    const unknown:string[]=[], uncertain=new Set<string>();return { rules, needs: requirements(data, rules, waive, unknown,uncertain), unknown,uncertain };
  }, [data.matrix, data.workspace, data.cycleId, ids, saved, partial, waive]);
  const stamps=useMemo(()=>new Map(needs.map(n=>{
    const cell=data.matrix!.cells[n.character][n.id.slice(n.character.length+1)]
    return [n.id,JSON.stringify([n.id,n.grade,n.socket,n.green,n.showSocket,waive,cell.raw,cell.equipment])]
  })),[needs,data.matrix,waive])
  const [review,markReview]=useState(false)
  useEffect(()=>{
    const available=new Set(stamps.values())
    const keep=(x:string)=>{
      const id=(JSON.parse(x)[0] as string).split('/')[0]
      return available.has(x)||editing===id||(!ids.includes(id)&&people.some(p=>p.id===id))||missing.some(p=>p.id===id)
    }
    if(excluded.some(x=>!keep(x))){
      markReview(true)
      setExcluded(prev=>prev.filter(keep))
    }
  },[stamps,excluded,editing])
  const active = useMemo(() => needs.filter(n => !excluded.includes(stamps.get(n.id)!)), [needs, excluded,stamps]);
  const compare=useMemo(()=>{
    const memo=new Map<Need,Map<InventoryItem,ReturnType<typeof assess>>>()
    return (n:Need,item:InventoryItem)=>{
      let items=memo.get(n)
      if(!items){items=new Map();memo.set(n,items)}
      let value=items.get(item)
      if(!value){value=assess(n,item,waive,Number(stones[n.character])||undefined);items.set(item,value)}
      return value
    }
  },[needs,waive,stones,data.daily])
  const matches = useMemo(() => allocate(active, [
    ...(stock ? data.daily!.warehouse.map(item => ({ item, from:'仓库' })) : []),
    ...(drops ? data.daily!.drops.map(item => ({ item, from:'掉落' })) : []),
  ].filter(s => s.item.account_id === data.accountId), waive,stones,(n,item)=>n.current?compare(n,item).accepted:meets(n,item.equipment,waive)), [compare,stones,data.daily, data.accountId, active, stock, drops, waive]);
  const grouped=useMemo(()=>{
    const map=new Map<string,typeof needs>()
    for(const n of needs){
      if(!map.has(n.character))map.set(n.character,[])
      map.get(n.character)!.push(n)
    }
    return map
  },[needs])
  const warehouseSet=useMemo(()=>new Set(data.daily!.warehouse),[data.daily])
  const pendants=useMemo(()=>[...(stock?data.daily!.warehouse:[]),...(drops?data.daily!.drops:[])].filter(i=>i.account_id===data.accountId&&i.equipment.equipment_type==='pendant'&&i.quantity>0),[data.daily,stock,drops,data.accountId])
  const ownersByItem=useMemo(()=>{
    const map=new Map<string,string[]>()
    for(const n of active){
      const match=matches.get(n.id)
      if(match)map.set(match.item.id,[...(map.get(match.item.id)??[]),n.name])
    }
    return map
  },[active,matches])
  const candidateSummary=useMemo(()=>{
    const cache=new Map<Need,{first?:InventoryItem;stone:boolean;ordered:()=>InventoryItem[]}>()
    return (n:Need)=>{
      const found=cache.get(n)
      if(found)return found
      const match=matches.get(n.id)?.item
      let first:InventoryItem|undefined,stone=false
      const rank=(item:InventoryItem)=>{
        const test=compare(n,item)
        return test.stone?0:test.pending?1:test.accepted?2:3
      }
      const order=(a:InventoryItem,b:InventoryItem)=>rank(a)-rank(b)||
        b.equipment.actual_grade-a.equipment.actual_grade||a.equipment.name.localeCompare(b.equipment.name,'zh')||a.id.localeCompare(b.id)
      for(const item of pendants){
        if(item===match)continue
        if(!first||order(item,first)<0)first=item
        if(compare(n,item).stone)stone=true
      }
      let sorted:InventoryItem[]|undefined
      const ordered=()=>sorted??=pendants.filter(i=>i!==match).sort(order)
      const value={first,stone,ordered};cache.set(n,value);return value
    }
  },[pendants,matches,compare])
  const remaining = active.filter(n => !matches.has(n.id));
  const counts=new Map<string,number>()
  for(const n of remaining)counts.set(n.character,(counts.get(n.character)??0)+1)
  const skipped = needs.length - active.length;
  const notes = [unknown.length && '部分资料待核实，仅列出已确认缺口。',skipped && '已手动排除 '+skipped+' 件。',matches.size && '已模拟抵扣 '+matches.size+' 件。'].filter(Boolean);
  const empty = unknown.length?'暂无已确认缺口，仍有待核实项':matches.size?'模拟抵扣后暂无额外需求':skipped?'除手动排除的部位外，暂无其他需求':'已选角色均已满足需求';
  const text = blocked ? '' : [...notes,shareText(remaining, format, short&&format!=='合并', waive)||empty].join('\n');

  useEffect(()=>{
    const box=preview.current
    if(!box||!showFull)return
    const resize=()=>{
      if(!window.matchMedia('(max-width: 620px)').matches){box.style.height='';return}
      box.style.height='auto';box.style.height=(box.scrollHeight+2)+'px'}
    resize();window.addEventListener('resize',resize)
    return ()=>{window.removeEventListener('resize',resize);box.style.height=''}
  },[showFull,text])
  function discard(targets:string[]){
    setPartial(old=>Object.fromEntries(Object.entries(old).filter(([id])=>!targets.includes(id))))
    setDrafts(old=>Object.fromEntries(Object.entries(old).filter(([id])=>!targets.includes(id))))
  }
  function resetRules(targets:string[]) {
    save(Object.fromEntries(Object.entries(saved).filter(([id])=>!targets.includes(id))),targets,true)
  }
  function save(next:Record<string,Rule>,targets=Object.keys(next).filter(id=>saved[id]!==next[id]),whole=false,resolve=false){
    setNotice(undefined)
    const remote=readRules(key)
    const {next:persist,conflicts:clashes}=remote?overlay(remote):{next:{...saved},conflicts:collisions}
    if(targets.some(id=>clashes[id])){setSaved(persist);return}
    const before={...persist}
    const clear:string[]=[]
    for(const id of targets){
      const current=persist[id]??defaults, prior=rule(id), value=next[id]
      const gradeChange=whole||value?.grade!==prior.grade||resolve
      if(!resolve&&locked(id))return
      if((gradeChange&&current.grade!==prior.grade&&current.grade!==value?.grade)||
         (whole&&((saved[id]??defaults).green!==current.green||(saved[id]??defaults).socket!==current.socket))){
        setSaved(persist);setNotice({text:'',message:'标准已变化，请核对后重试'});return
      }
    }
    for(const id of targets){
      const current=persist[id]??defaults, prior=rule(id), value=next[id]
      if(!value){delete persist[id];clear.push(id);continue}
      const merged=whole?value:{
        grade:resolve||value.grade!==prior.grade?value.grade:current.grade,
        green:value.green!==prior.green||partial[id]?.green!=null?value.green:current.green,
        socket:value.socket!==prior.socket||partial[id]?.socket!=null?value.socket:current.socket}
      if(!valid(merged)){
        const fields={...partial[id]}
        if(value.green!==prior.green)fields.green=value.green
        if(value.socket!==prior.socket)fields.socket=value.socket
        setPartial(old=>({...old,[id]:fields}))
        continue
      }
      persist[id]=merged
      if(whole||resolve||value.grade!==prior.grade||partial[id])clear.push(id)
    }
    if(remote&&!Object.keys(clashes).length){
      try{
        localStorage.setItem(key,JSON.stringify(persist))
        pendingRules.current.clear()
        setFailed(false);setSaved(persist);discard(clear);return
      }catch{/* keep session changes below */}
    }
    for(const id of targets){
      if(before[id]===persist[id])continue
      const base=pendingRules.current.get(id)?.base??before[id]??defaults
      pendingRules.current.set(id,{base,value:persist[id]})
    }
    setFailed(true)
    setSaved(persist);discard(clear)
  }
  useEffect(()=>{
    const box=reviewBox.current
    if(!box||blocked||!needs.length)return
    const observer=new IntersectionObserver(([entry])=>setJump(!entry.isIntersecting),{threshold:0.5})
    observer.observe(box.querySelector('summary')!)
    return ()=>observer.disconnect()
  },[blocked,needs.length])
  const describeRule=(r:Rule)=>[r.grade||'未设品级',r.socket?'需孔':'不限孔',r.green?'需绿字':'不限绿字'].join(' · ')
  function fields(name: string, r: Rule, update: (r: Rule) => void,id?:string) {
    const unified=!id
    if(id&&name==='统一')name='角色「统一」'
    return <>
      <input type="number" min="1" max="2147483647" id={id?'wish-'+id:undefined} aria-label={name+' 最低品级'} onFocus={()=>{edit(id);if(id)lastRow.current=id}}
        value={id&&drafts[id]?drafts[id].value:r.grade||''}
        onChange={e=>id?setDrafts({...drafts,[id]:{base:drafts[id]?.base??r.grade,value:e.target.value}}):update({...r,grade:Number(e.target.value)})}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing)return
          if(e.key==='Escape'&&id&&drafts[id]){e.stopPropagation();e.preventDefault();discard([id])}
          if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur()}
        }}
        onBlur={e=>{
          edit(undefined)
          if((id&&locked(id))||e.relatedTarget?.closest('.dialog-heading,.wish-reconcile'))return
          if(id&&drafts[id]){
            const grade=Number(drafts[id].value)
            if(!valid({...r,grade}))return
            if(grade!==r.grade)update({...r,grade})
            else discard([id])
          }
        }}/>
      {unified?<label className="check"><input aria-label={name + ' 体质孔'} type="checkbox" disabled={id?locked(id):conflict} checked={r.socket} onChange={e => update({ ...r, socket:e.target.checked })}/>体质孔</label>:<label className="wish-hit"><input aria-label={name + ' 体质孔'} type="checkbox" disabled={id?locked(id):conflict} checked={r.socket} onChange={e => update({ ...r, socket:e.target.checked })}/></label>}
      {unified?<label className="check"><input aria-label={name + ' 绿字'} type="checkbox" disabled={id?locked(id):conflict} checked={r.green} onChange={e => update({ ...r, green:e.target.checked })}/>绿字</label>:<label className="wish-hit"><input aria-label={name + ' 绿字'} type="checkbox" disabled={id?locked(id):conflict} checked={r.green} onChange={e => update({ ...r, green:e.target.checked })}/></label>}
    </>;
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setNotice({ text, message:'已复制' });
    } catch {
      preview.current?.focus();
      preview.current?.select();
      setNotice({ text, message:'无法自动复制，请手动复制选中文字' });
    }
  }
  return <div className="wish" onChange={() => setNotice(undefined)}>
    <section>
      <small>清单标准独立于首页模式{absent>0&&" · 参与 "+(selected.length-absent)+" 人"}{targetDirty&&" · 首页目标未应用"}</small>
      <div className="wish-bar">
        <button onClick={() => { setNotice(undefined); setIds(people.map(p => p.id)); }}>全选</button>
        <button onClick={() => { setNotice(undefined); setIds(people.filter(p => !ids.includes(p.id)).map(p => p.id)); }}>反选</button>
        <button disabled={!!conflict||!ids.some(id=>saved[id])} onClick={()=>resetRules(ids)}>所选恢复默认</button><span>已选 {selected.length}/{people.length}</span>

      </div>
      {people.length > 1 && <div className="wish-all"><span>统一标准</span>{fields('统一', uniform, r=>{customize(true);setUniform(r)})}
        <button title="应用到已选角色" disabled={!!conflict||!valid(uniform) || !selected.some(p=>p.imported)}
          onClick={() => save({ ...saved, ...Object.fromEntries(selected.filter(p=>p.imported).map(p => [p.id, uniform])) },selected.filter(p=>p.imported).map(p=>p.id),true)}><span className="wide-caption">应用到 </span><span className="compact-caption">应用 </span>{selected.length-absent} 人</button></div>}
      <div className="wish-row wish-head"><span>角色</span><span>最低品级</span><span>体质孔</span><span>绿字</span><span>还缺</span></div>
      {people.map(({ id, name, imported }) => <div key={id} className="wish-row" data-invalid={imported&&ids.includes(id) && !valid(rule(id))}>
        <div className="wish-name"><label className="check"><input type="checkbox" checked={ids.includes(id)}
          onChange={e => setIds(e.target.checked ? [...ids,id] : ids.filter(x => x !== id))}/><span title={name} className="wish-person" style={expanded===id?{whiteSpace:"normal"}:undefined}>{name}</span></label>{name.length>5&&<button aria-label={'展开名称 '+name} aria-expanded={expanded===id} onClick={()=>expand(expanded===id?'':id)}>{expanded===id?'收起':'…'}</button>}<small>{!imported?'未导入':ids.includes(id)&&!valid(rule(id))&&!drafts[id]?'请填写有效品级或设置账号目标':''}</small>{people.length > 1 && <button aria-label={`仅选此人 ${name}`} onClick={() => setIds([id])}>仅选</button>}{saved[id]&&<button disabled={locked(id)} aria-label={name+" 恢复默认"} onClick={()=>resetRules([id])} title="自定义 · 恢复默认，跟随账号">恢复</button>}</div>
        {imported?fields(name, rule(id), r => save({ ...saved, [id]:r }),id):<span style={{gridColumn:"2/5"}}>不参加计算</span>}
        <strong>{!blocked && imported && rules[id] ? counts.get(id) || (uncertain.has(id)||!imported?'待核实':0) : '—'}</strong>
        {collisions[id]?<div className="wish-reconcile" role="alert">
          {name} · 存储恢复后发现修改<br/>最新 {describeRule(collisions[id])}<br/>本页 {describeRule(rule(id))}
          <button onClick={()=>resolveLocal(id,false)}>采用最新</button><button onClick={()=>resolveLocal(id,true)}>保留本页</button>
        </div>:locked(id)?<div role="alert" className="wish-reconcile">
          另一页已修改 {name} · 最新 {rule(id).grade} / 草稿 {drafts[id].value||'未填'}
          <button onClick={()=>discard([id])}>采用最新</button>
          <button disabled={!valid({...defaults,grade:Number(drafts[id].value)})} onClick={()=>save({...saved,[id]:{...rule(id),grade:Number(drafts[id].value)}},[id],false,true)}>保留草稿品级</button>
        </div>:drafts[id]&&<div className="wish-reconcile">
          <span>{!valid({...defaults,grade:Number(drafts[id].value)})?'请填有效品级':'回车或离开后更新预览'}</span>
          <button onPointerDown={e=>e.preventDefault()} onClick={()=>discard([id])}>撤销输入</button>
        </div>}
      </div>)}
      <div className="wish-bar wish-options">
        <label className="check"><input type="checkbox" checked={waive} onChange={e => setWaive(e.target.checked)}/>高品级免孔和绿字</label>
        <label className="check"><input type="checkbox" checked={stock} onChange={e => setStock(e.target.checked)}/>模拟仓库抵扣</label>
        <label className="check"><input type="checkbox" checked={drops} onChange={e => setDrops(e.target.checked)}/>模拟掉落抵扣</label>
      </div>
      {failed&&<button disabled={!!Object.keys(collisions).length} onClick={()=>save(saved,[])}>重试保存标准</button>}
      <small>{failed ? '本页有标准未同步，关闭清单后可能丢失。' : '标准保存在本机。'}{stock||drops?'模拟抵扣 '+[stock?'仓库':'',drops?'掉落':''].filter(Boolean).join('、')+'，不占用装备。':'不抵扣。'}</small>
    </section>
    <section className="share-preview">
      <div className="share-title"><b>清单预览</b><button className="quiet-button" disabled={pending} onClick={() => { setNotice(undefined); void refresh(); }}>刷新装备</button><span role="status">{notice&&(notice.text === text||!notice.text)&&notice.message}</span><button className="primary" disabled={!!blocked} onClick={copy}>复制清单</button></div>
      <div className="menu-tabs">{(['角色','部位','合并'] as const).map(f => <button key={f} aria-pressed={format === f}
        onClick={() => { setFormat(f); setNotice(undefined); }}>{f === '合并' ? '合并需求' : '按' + f}</button>)}
        {format!=='合并'&&<label className="check"><input type="checkbox" checked={short} onChange={e => setShort(e.target.checked)}/>精简</label>}
      </div>
      {blocked ? <p role="status">{blocked} {invalidDraft&&draft&&ids.includes(draft.id)?<button onClick={()=>document.getElementById('wish-'+draft.id)?.focus()}>定位品级</button>:!conflict&&!!missing.length&&<button onClick={()=>Array.from(document.querySelectorAll<HTMLInputElement>('.wish-row[data-invalid=true] input[type=number]'))[0]?.focus()}>定位品级</button>}</p> : <>
        <div className="share-stats"><b>{!remaining.length&&unknown.length?'暂无已确认缺口，仍待核实':'仍需 '+remaining.length+' 件'}</b>
          {!!needs.length&&jump&&<button onClick={()=>{const box=reviewBox.current;if(box){box.open=true;box.querySelector('summary')?.focus();box.scrollIntoView({block:'start'})}}}>去核对</button>}
        <button className="compact-caption" aria-expanded={showFull} onClick={()=>{full(!showFull);if(showFull&&lastRow.current)requestAnimationFrame(()=>document.getElementById("wish-"+lastRow.current)?.focus())}}>{showFull?'收起全文':'展开全文'}</button>
          {!!skipped&&<span>排除 {skipped} 件</span>}{!!matches.size&&<span>抵扣 {matches.size} 件</span>}
          {unknown.length>absent&&<span>待判 {unknown.length-absent} 个部位</span>}{!!absent&&<span>未导入 {absent} 人</span>}
        </div>
        {short&&format!=='合并'&&<small>精简省略一般标准，腰坠保留必要条件</small>}
        {unknown.length>0&&<details><summary>查看未计入项目</summary>{unknown.join('、')}</details>}
        <textarea className={showFull?'full-share':''} readOnly ref={preview} rows={8} aria-label="待复制清单" value={text}/>

      </>}
    </section>
    {review&&<div role="status">范围、装备或标准已变化，受影响的临时排除已恢复，请重新核对。<button onClick={()=>markReview(false)}>知道了</button></div>}
    {stoneReset&&<small role="status">腰坠或周期已变，已清除失效的临时石效。</small>}
    <details onToggle={e=>setOpened(e.currentTarget.open)} ref={reviewBox} hidden={!!blocked || !needs.length}><summary>核对抵扣与临时排除 · 穿戴缺 {needs.length} 件</summary>
      <button onClick={()=>{preview.current?.focus();preview.current?.scrollIntoView({block:'center'})}}>返回预览</button>
      <button disabled={!excluded.length} onClick={()=>setExcluded([])}>恢复全部临时排除</button> 取消勾选即排除
      {opened&&!blocked&&selected.map(p => <div className="wish-bar" key={p.id}><b>{p.name}</b>
        {grouped.get(p.id)?.map(n => {
          const match = matches.get(n.id);
          const current=n.current
          const skipped=excluded.includes(stamps.get(n.id)!)
          const expanded=explanations.has(n.id)
          const count=current&&!skipped?pendants.length-(match?1:0):0
          const chosen=current&&match?compare(n,match.item):undefined
          const info=count?candidateSummary(n):undefined
          const candidates=expanded&&info?info.ordered():info?.first?[info.first]:[]
          const reasons=(expanded?candidates:candidates.slice(0,match?0:1)).map(i=>{
            const r=compare(n,i)
            const owners=ownersByItem.get(i.id)??[]
            const reason=r.reason||(owners.length>=i.quantity?'已模拟抵扣给 '+owners.join('、'):'符合标准 · 可替代')
            return {id:i.id,text:(warehouseSet.has(i)?'仓库':'掉落')+' · '+[i.label,i.equipment.name,i.equipment.note,reason].filter(Boolean).join(' · '),stone:r.stone}
          })
          const needsStone=current&&!skipped&&(stones[p.id]||info?.stone)
          return <div key={n.id}><label className="check"><input type="checkbox" checked={!excluded.includes(stamps.get(n.id)!)}
            onChange={e => setExcluded(e.target.checked ? excluded.filter(x => x !== stamps.get(n.id)) : [...excluded,stamps.get(n.id)!])}/>
            {n.slot}{match && ' · ' + match.from + ' ' + [match.item.label,match.item.equipment.name,data.workspace.cycles.find(c=>c.id===match.item.equipment.cycle_origin_id)?.name,choiceSummary(match.item.choices,n.type==='weapon'),match.item.equipment.note].filter(Boolean).join(' · ')}</label>
            {chosen&&<small>{chosen.summary}</small>}
            {skipped?<small>手动排除</small>:count===1&&!match?<small>{reasons[0]?.text}</small>:!!count&&<details open={expanded} onToggle={e=>{
              const visible=e.currentTarget.open
              explain(old=>{if(old.has(n.id)===visible)return old;const next=new Set(old);if(visible)next.add(n.id);else next.delete(n.id);return next})
            }}><summary>{match?'其他候选':expanded?'未抵扣原因':reasons[0]?.text} · {count} 件配置</summary>{expanded&&reasons.map(r=><small key={r.id}>{r.text}</small>)}</details>}
            {current&&needsStone&&<label>本次腰坠参照<StoneReference stone={stones[p.id]??''} set={value=>setRefs({...refs,[p.id]:{key:stoneKey(p.id),value}})}/></label>}</div>;
        })}</div>)}
    </details>
  </div>;
}
