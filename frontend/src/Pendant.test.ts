import {test,expect} from 'vitest'
import {comparePendant,pack,type Worn} from './Pendant'
import {matches,allocate,shareText,type Need} from './wishlist'
import type {Template,InventoryItem} from './types'

const worn:Worn={quality:'orange',current:true,origin:'a',special:false,level:4,base:100,gain:4,stone:17,holes:1,effects:[17],enchant:72}
const current={equipment_type:'pendant',actual_grade:80,green_stats_ok:true,has_constitution_socket:true,socket_applicable:true,worn} as Template
const rule:Need={character:'a',id:'a/pendant',type:'pendant',label:'腰坠',slot:'腰坠',name:'甲',grade:100,socket:true,green:true,showSocket:true,current,cycle:'a'}
function supply(base:number,green=true,hole=true){
 return {equipment:{...current,worn:undefined,actual_grade:120,pendant:pack({quality:'normal',limit:6}),green_stats_ok:green,has_constitution_socket:hole,catalog_constitution:base},choices:{enchant:{state:'unknown',constitution:null}},quantity:1} as InventoryItem
}
test('本期橙坠只免品级，换季恢复门槛',()=>{
 expect(matches(rule,current,true)).toBe(true)
 expect(matches(rule,{...current,actual_grade:200,green_stats_ok:false},true)).toBe(false)
 expect(matches(rule,{...current,worn:{...worn,current:false}},true)).toBe(false)
})
test('高品低体质不抵扣，提升给一人',()=>{
 const needs=[rule,{...rule,id:'b/pendant',character:'b'}]
 expect(allocate(needs,[{from:'仓库',item:supply(90)}],true).size).toBe(0)
 expect(allocate(needs,[{from:'仓库',item:supply(110)}],true).size).toBe(1)
 expect(comparePendant(current,supply(100))?.result).toBe('持平')
 expect(comparePendant(current,supply(150,true,false))?.result).toBe('有取舍')
 expect(comparePendant(current,supply(110,false))?.result).toBe('有取舍')
})
test('空孔待核实、特殊附魔、当前附魔相同但未知',()=>{
 const empty={...current,worn:{...worn,effects:[null],stone:0}}
 expect(comparePendant(empty,supply(110))?.result).toBe('待核实')
 expect(comparePendant(empty,supply(110),true,true,17)?.better).toBe(true)
 expect(comparePendant({...current,worn:{...worn,special:true}},supply(110))?.result).toBe('待核实')
 expect(comparePendant({...current,worn:{...worn,enchant:null}},supply(110))?.text).toContain('相同附魔未计')
})
test('不按多孔顺序选石，按临时参照复算',()=>{
 for(const effects of [[17,26],[26,17],[null,17],[17,null]]){
  const now={...current,worn:{...worn,holes:2,effects,stone:effects.includes(null)?17:43}}
  expect(comparePendant(now,supply(160))?.result).toBe('待核实')
  expect(comparePendant(now,supply(160),true,true,17)?.better).toBe(true)
 }
})
test('其他部位需孔不影响免孔腰坠分享',()=>{
 for(const mode of ['角色','部位','合并'] as const)for(const short of [true,false]){
  const text=shareText([{...rule,type:'hat',label:'帽子'},{...rule,showSocket:false}],mode,short,true)
  const row=text.split(/[；\n]/).find(x=>x.includes('腰坠'))!
  expect(row).toContain('本期橙坠')
  expect(row).not.toContain('体质孔')
 }
})
