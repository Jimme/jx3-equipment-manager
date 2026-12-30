import type {Cycle,Template} from './types'
export type Quality='orange'|'normal'
export type Facts={quality?:Quality;item?:number}
export type GradeRule=Facts & {slot:string;grade:number}
export const slots=['weapon','ranged','chest','hat','necklace','ring','belt','pendant','legs','feet','wrist']
export const kind=(slot:string)=>['weapon','ranged'].includes(slot)?6:['ring','necklace','pendant'].includes(slot)?8:7
export const rulesOf=(c?:Cycle):GradeRule[]=>JSON.parse(c?.grade_rules||'[]').map((r:GradeRule)=>({...r,item:r.item??undefined,quality:r.quality??undefined}))
export const parseFacts=(e?:Template|null):Facts=>{
 const {quality,item}=JSON.parse(e?.pendant||'{}')
 return {quality,item}
}
export function pack({item,quality}:Facts){
 return item!=null||quality?JSON.stringify({quality,item}):null
}
export const identity=(e:{item_id?:number;quality?:Quality|null})=>[e.item_id&&'#'+e.item_id,e.quality==='orange'?'橙色':e.quality==='normal'?'非橙':''].filter(Boolean).join(' ')
type Compared={item_id?:number;quality?:Quality|null}&Pick<Template,'possible_grades'|'comparison_grade'|'comparison_basis'>&{actual_grade:number|null}
export const gradeOf=(e:Compared)=>e.comparison_basis==='actual'||e.comparison_grade===undefined?e.actual_grade:e.comparison_grade
export const grades=(e:Compared)=>e.comparison_basis==='pending'&&e.possible_grades?e.possible_grades:[gradeOf(e)]
export function gradeText(e:Compared){
 const g=gradeOf(e)
 return (identity(e)?identity(e)+' · ':'')+(e.actual_grade==null?(g==null?'品级待识别':'真品待识别'):e.actual_grade+' 品')+
 (e.comparison_basis==='pending'?' · 品质待核实':e.comparison_basis==='item'||e.comparison_basis==='quality'?' · '+(e.comparison_basis==='item'?'指定装备':'部位与品质')+'按 '+g+' 比较':'')
}
