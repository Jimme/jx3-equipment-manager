import {useState,useEffect,useRef} from 'react'
import type {Data,InventoryItem,Template} from './types'

export type Quality='normal'|'orange'
type Facts={quality?:Quality;confirmed?:true;item?:number;limit?:number;level?:number;gain?:number;holes?:number;special?:true}
type N=number|null
export type Worn={quality:Quality|null;current:boolean|null;origin:string|null;special:boolean;level:number;base:N;gain:N;stone:N;enchant:N;effects:N[];holes:number}

export function parseFacts(e?:Template|null):Facts{return e?.pendant?JSON.parse(e.pendant):{}}
export function pack(f:Facts){
 const {quality,confirmed,item,limit,level,gain,holes,special}=f
 const raw=JSON.stringify({quality,confirmed,item,limit,level,gain,holes,special})
 return raw==='{}'?null:raw
}
export function exemption(e:Template,cycle?:string){
 if(e.equipment_type!=='pendant')return false
 if(e.worn)return e.worn.current
 const f=parseFacts(e)
 if(f.quality==='normal'||(f.confirmed&&e.cycle_origin_id!==cycle))return false
 return f.quality==='orange'&&f.confirmed?true:null
}
export function PendantEditor({facts:f,change,socket,beginItem}:{beginItem?:()=>void;facts:Facts;change:(f:Facts)=>void;socket:boolean}){
 function number(k:'item'|'limit'|'level'|'gain'|'holes',label:string,min=0,max=2147483647){
  return <label>{label}<input type="number" onFocus={k==='item'?beginItem:undefined} min={min} max={max} value={f[k]??''} onChange={e=>change({...f,[k]:e.target.value===''?undefined:Number(e.target.value)})}/></label>
 }
 return <fieldset className="pendant-grid"><legend>腰坠比较 · 选填</legend>
 <label>品质<select aria-label="品质" value={f.quality??''} onChange={e=>change({...f,quality:e.target.value as Quality||undefined})}><option value="">待核实</option><option value="normal">普通</option><option value="orange">橙色</option></select></label>
 <label className="check"><input type="checkbox" checked={!!f.confirmed} onChange={e=>change({...f,confirmed:e.target.checked||undefined})}/>已核实原周期</label>
 {number('item','装备编号',1)}{number('limit','精炼上限',0,8)}
 {number('level','精炼等级',0,8)}{number('gain','该级体质增量')}
 {socket&&number('holes','体质孔数（默认 1）',1,3)}
 <label className="check"><input type="checkbox" checked={!!f.special} onChange={e=>change({...f,special:e.target.checked||undefined})}/>特殊附魔 · 使用下方贡献</label>
 </fieldset>
}

// null means the ordinary grade rules apply. Unknown contributions never become zero.
export function comparePendant(now:Template,item:InventoryItem,socket=true,green=true,stone?:number){
 if(now.equipment_type!=='pendant')return null
 const w=now.worn,e=item.equipment,f=parseFacts(e)
 if(f.quality==='normal'&&w?.quality==='normal')return null
 if(!w)return {result:'待核实',text:'缺穿戴资料',better:false}
 const base=e.base_constitution_override??e.catalog_constitution
 const n=Math.min(w.level,f.limit??w.level)
 const gain=n===f.level?f.gain:(base==null||n>8||n>0&&f.limit==null?null:Math.floor((base*n*(7+3*n)+1000)/2000))
 const count=e.has_constitution_socket?f.holes??1:0
 const effects=w.effects
 const applied=stone==null?w.stone:w.holes*stone
 const ambiguous=count>0&&stone==null&&(!effects.length||effects.includes(null)||
   (effects.length!==count&&new Set(effects).size!==1))
 const special=w.special||f.special
 const enchant=item.choices.enchant
 const extra=special?(enchant.state==='none'?0:enchant.constitution):w.enchant
 const current=[!w.quality&&'品质',w.base==null&&'基础体质',w.gain==null&&'精炼增量',
   now.has_constitution_socket==null&&'体质孔',special&&w.enchant==null&&'特殊附魔',green&&now.green_stats_ok==null&&'绿字'].filter(Boolean)
 const candidate=[!f.quality&&'品质',base==null&&'基础体质',gain==null&&'精炼上限或对应增量',
   e.has_constitution_socket==null&&'体质孔',special&&extra==null&&'特殊附魔',green&&e.green_stats_ok==null&&'绿字'].filter(Boolean)
 const needsStone=ambiguous||applied==null
 if(!w.quality||!f.quality||now.has_constitution_socket==null||e.has_constitution_socket==null||
    special&&(extra==null||w.enchant==null)||w.level>8||needsStone||base==null||w.base==null||w.gain==null||gain==null){
   const text=[current.length&&'当前待核实 '+current.join('、'),candidate.length&&'候选待核实 '+candidate.join('、'),
     needsStone&&'仅本次选择参照石效',w.level>8&&'当前精炼等级超出已核实范围'].filter(Boolean).join(' · ')
   const focus=!w.quality?'.pendant-grid select':w.base==null?'[data-field=基础体质]':w.gain==null?'[data-field=精炼增量]':
     special&&w.enchant==null?'[data-field=永久附魔体质]':now.has_constitution_socket==null?'.socket-options button':null
   return {result:'待核实',needsStone,text,focus,better:false}
 }
 let gems=0
 for(let i=0;i<count;i++)gems+=stone??effects[i]??effects[0]!
 const delta=base+gain+gems-w.base-w.gain-applied+(special?extra!-w.enchant!:0)
 const checks:[string,boolean|null,boolean|null][]=[]
 if(green)checks.push(['绿字',now.green_stats_ok,e.green_stats_ok])
 if(socket)checks.push(['孔',!now.socket_applicable||now.has_constitution_socket,!e.socket_applicable||e.has_constitution_socket])
 const losses=checks.filter(([,a,b])=>a===true&&b===false)
 const wins=checks.filter(([,a,b])=>a===false&&b===true)
 const uncertain=checks.some(([,a,b])=>a==null||b==null)
 const up=delta>0||wins.length>0,down=delta<0||losses.length>0
 const result=up&&down?'有取舍':uncertain?'待核实':up?'推荐更换':down?'不推荐':'持平'
 const part=(name:string,a:N,b:N)=>name+' '+a+(a===b?'':'→'+b)
 const parts=[part('基础',w.base,base),part('精炼',w.gain,gain)+(n<w.level?'（上限 '+n+'）':''),part('孔',applied,gems),
  extra==null?'相同附魔未计':part('附魔',w.enchant,extra),...wins.map(x=>x[0]+'改善'),...losses.map(x=>x[0]+'退步')]
 const text=['体质 '+(delta>0?'+':'')+delta,...parts,...(uncertain?['属性待核实']:[])].join(' · ')
 return {result,text,breakdown:parts.join(' · '),delta,better:result==='推荐更换'}
}

export function StoneReference({stone,set}:{stone:string;set:(value:string)=>void}){
 return <select aria-label="参照体质石" value={stone} onChange={e=>set(e.target.value)}><option value="">沿用实际石效</option>
 {[2,5,8,11,14,17,26,38].map((v,i)=><option key={v} value={v}>有效 {i+1} 级 · +{v}</option>)}</select>
}
export function PendantCompare({data,now,edit,returning}:{returning?:string;data:Data;now:Template;edit?:(item:InventoryItem)=>void}){
 const [stone,set]=useState('')
 const choice=useRef<HTMLDetailsElement>(null)
 useEffect(()=>{if(returning&&choice.current){choice.current.querySelector('summary')?.focus();choice.current.scrollIntoView({block:'center'})}},[returning])
 const items=[...data.daily!.warehouse,...data.daily!.drops].filter(x=>x.equipment.equipment_type==='pendant'&&x.quantity)
 const relevant=items.filter(x=>now.worn?.quality!=='normal'||parseFacts(x.equipment).quality!=='normal')
 if(!relevant.length)return null
 const showStone=now.has_constitution_socket||relevant.some(x=>x.equipment.has_constitution_socket)
 return <details open={returning?true:undefined} className="pendant-compare"><summary>同养成比较 · 仅本次查看</summary>
 <p>按当前精炼和可沿用的附魔比较单件，不改变穿戴或层数。</p>
 {showStone&&<label>双方参照体质石<StoneReference stone={stone} set={set}/></label>}
 {relevant.map(x=>{
  const r=comparePendant(now,x,true,true,stone?Number(stone):undefined)
  const source=data.daily!.warehouse.includes(x)?'仓库':'掉落'
  const p=parseFacts(x.equipment)
  const delta=r&&'delta' in r?r.delta:undefined
  const status=(b:boolean|null)=>b==null?'待核实':b?'通过':'未通过'
  const basis=[now,x.equipment].map((e,i)=>{
    const quality=i?p.quality:now.worn?.quality
    return (i?'候选':'当前')+' · '+(quality==='orange'?'橙色':quality==='normal'?'普通':'品质待核实')+
      ' · 体质孔'+(e.socket_applicable===false?'免检':status(e.has_constitution_socket))+' · 绿字'+status(e.green_stats_ok)
  })
  return <details key={x.id} ref={returning===x.id?choice:undefined} open={returning===x.id||undefined} className="pendant-choice"><summary>{source} · {x.equipment.name} {x.equipment.actual_grade} 品 {p.item?'#'+p.item:''} {delta!=null?' · 体质 '+(delta>0?'+':'')+delta:''} · {r?.result}</summary>
   <small>原周期 · {data.workspace.cycles.find(c=>c.id===x.equipment.cycle_origin_id)?.name}</small>
   <small>属性核对 · {basis[0]}<br/>{basis[1]} {p.quality==='orange'&&!p.confirmed?'（候选归属待核实）':''} {now.worn?.quality==='orange'&&!now.worn.origin?'（当前归属待核实）':''} </small>
   {r&&'focus' in r&&r.focus&&<button type="button" onClick={event=>{
     const detail=event.currentTarget.closest('#outfit-pendant')
     const field=detail?.querySelector<HTMLElement>(r.focus!)
     field?.focus();field?.scrollIntoView({block:'center'})
   }}>核对当前腰坠</button>}
   <small>换装依据 · {r&&'breakdown' in r?r.breakdown:r?.text} {x.equipment.note}</small>
   {edit?<button type="button" onClick={()=>edit(x)}>核对{source}这件腰坠</button>:<small>请先保存或放弃当前修改，再核对候选。</small>}
  </details>
 })}
 </details>
}
