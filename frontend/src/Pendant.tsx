import {useState} from 'react'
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
export function PendantEditor({facts:f,change,socket}:{facts:Facts;change:(f:Facts)=>void;socket:boolean}){
 function number(k:'item'|'limit'|'level'|'gain'|'holes',label:string,min=0,max=2147483647){
  return <label>{label}<input type="number" min={min} max={max} value={f[k]??''} onChange={e=>change({...f,[k]:e.target.value===''?undefined:Number(e.target.value)})}/></label>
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
 const unknown=(text:string)=>({result:'待核实',text,better:false})
 if(!w?.quality||!f.quality)return unknown('请核实双方品质')
 const base=e.base_constitution_override??e.catalog_constitution
 if(base==null||w.base==null)return unknown('缺基础体质')
 const n=Math.min(w.level,f.limit??w.level)
 if(w.gain==null||w.level>8||n>8||(n>0&&f.limit==null&&f.level!==n))return unknown('缺精炼上限或对应增量')
 const gain=n===f.level?f.gain!:Math.floor((base*n*(7+3*n)+1000)/2000)
 if(now.has_constitution_socket==null||e.has_constitution_socket==null)return unknown('缺体质孔资料')
 const count=e.has_constitution_socket?f.holes??1:0
 const effects=w.effects
 const applied=stone==null?w.stone:w.holes*stone
 if(applied==null)return unknown('请核实体质石效果')
 let gems=0
 for(let i=0;i<count;i++){
  const value=stone??effects[i]??(new Set(effects).size===1?effects[0]:null)
  if(value==null)return unknown('请选择参照石效')
  gems+=value
 }
 const special=w.special||f.special
 const enchant=item.choices.enchant
 const extra=special?(enchant.state==='none'?0:enchant.constitution):w.enchant
 if(special&&(extra==null||w.enchant==null))return unknown('请核实特殊附魔')
 const delta=base+gain+gems-w.base-w.gain-applied+(special?extra!-w.enchant!:0)
 const checks:[string,boolean|null,boolean|null][]=[]
 if(green)checks.push(['绿字',now.green_stats_ok,e.green_stats_ok])
 if(socket)checks.push(['孔',!now.socket_applicable||now.has_constitution_socket,!e.socket_applicable||e.has_constitution_socket])
 const losses=checks.filter(([,a,b])=>a===true&&b===false)
 const wins=checks.filter(([,a,b])=>a===false&&b===true)
 const uncertain=checks.some(([,a,b])=>a==null||b==null)
 const up=delta>0||wins.length>0,down=delta<0||losses.length>0
 const result=up&&down?'有取舍':uncertain?'待核实':up?'推荐更换':down?'不推荐':'持平'
 const text=['体质 '+(delta>0?'+':'')+delta,'基础 '+w.base+'→'+base,'精炼 '+w.gain+'→'+gain+(n<w.level?'（上限 '+n+'）':''),'孔 '+applied+'→'+gems,
  extra==null?'相同附魔未计':'附魔 '+w.enchant+'→'+extra,...wins.map(x=>x[0]+'改善'),...losses.map(x=>x[0]+'退步'),...(uncertain?['属性待核实']:[])].join(' · ')
 return {result,text,better:result==='推荐更换'}
}

export function StoneReference({stone,set}:{stone:string;set:(value:string)=>void}){
 return <select aria-label="参照体质石" value={stone} onChange={e=>set(e.target.value)}><option value="">沿用实际石效</option>
 {[2,5,8,11,14,17,26,38].map((v,i)=><option key={v} value={v}>有效 {i+1} 级 · +{v}</option>)}</select>
}
export function PendantCompare({data,now}:{data:Data;now:Template}){
 const [stone,set]=useState('')
 const items=[...data.daily!.warehouse,...data.daily!.drops].filter(x=>x.equipment.equipment_type==='pendant'&&x.quantity)
 if(!items.length)return null
 return <details className="pendant-compare"><summary>同养成比较 · 仅本次查看</summary>
 <p>按当前精炼和可沿用的附魔比较单件，不改变穿戴或层数。</p>
 <label>双方参照体质石<StoneReference stone={stone} set={set}/></label>
 {items.map(x=>{const r=comparePendant(now,x,true,true,stone?Number(stone):undefined)
 return <p key={x.id}><b>{data.daily!.warehouse.includes(x)?'仓库':'掉落'} · {x.equipment.name} {x.label} · {r?.result??'按普通品级比较'}</b><br/>{r?.text}</p>})}</details>
}
