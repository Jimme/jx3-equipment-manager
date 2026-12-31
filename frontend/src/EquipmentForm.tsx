import { parseFacts, pack, rulesOf, type Quality } from './grades'
import {Lookup,GradeRules,type Info} from './GradeRules'
import { GradeOptions, Origin } from './GradeFields';
import type { ReactNode } from 'react';
import { useLayoutEffect, useEffect, useId, useRef, useState } from 'react';
import { api } from './api';
import { invalidDetail, equipmentInput } from './batchFields';
import { ChoicesFields, draftChoices, serializeChoices } from './ChoicesFields';
import type { Data, EquipmentChoices, EquipmentInput, InventoryItem, Run, Template } from './types';

export function BinaryChoice({ title, value, yes, no, hint, onChange }: { title: string; value: string; yes: string; no: string; hint?: string; onChange: (value: string) => void }) {
  const name = useId();
  return <fieldset className="binary-choice" aria-describedby={hint ? `${name}-hint` : undefined}>
    <legend>{title}</legend>
    <div>
      {[['true', yes], ['false', no], ['', '未知']].map(([option, label]) =>
        <label key={option}><input type="radio" name={name} value={option} checked={value === option} required onChange={() => onChange(option)}/>{label}</label>
      )}
    </div>
    {hint && <small id={`${name}-hint`}>{hint}</small>}
  </fieldset>;
}

type Props = {
  lockSave?:boolean;
  data: Data; type: string; current?: Template | null; initialChoices?: EquipmentChoices | null; initialGrade?: number; initialCycle?:string; onContinue?:(grade:number,cycle:string)=>void;
  pending: boolean; run: Run; close: () => void; savedClose?: () => void;
  onSave: (equipment: EquipmentInput, choices: EquipmentChoices) => Promise<unknown>;
  lastEquipment?: Template | null; description?: string; leadingFields?: ReactNode; correction?: {quantity:number; baseline?:InventoryItem; items:InventoryItem[]};
  allowCopy?: boolean;
  onDirty?: (dirty: boolean) => void; onSpecificDirty?: (dirty: boolean) => void; extraDirty?: boolean;
  submitLabel?: string; success?: string;
};

export function EquipmentForm({ lockSave, data, type, current = null, initialChoices = null, initialGrade, initialCycle, onContinue, pending, run, close, savedClose, onSave, lastEquipment, description, leadingFields, correction, allowCopy = true, onDirty, onSpecificDirty, extraDirty = false, submitLabel = '保存装备', success = '装备已保存' }: Props) {
  const fieldsFor = (t: Template | null) => ({
    grade:String(t?.actual_grade ?? initialGrade ?? ''), cycle_origin_id:t?.cycle_origin_id ?? initialCycle ?? data.cycleId, catalog_constitution:t?.catalog_constitution ?? null, has_constitution_socket:t?.has_constitution_socket!=null?String(t.has_constitution_socket):'',green_stats_ok:t?.green_stats_ok!=null?String(t.green_stats_ok):'',
    base_constitution_override: t?.base_constitution_override?.toString() ?? '', name: t?.name ?? '', note: t?.note ?? '',
  });
  const [facts,setFacts]=useState(()=>parseFacts(current))
  const cycle=data.workspace.cycles.find(c=>c.id===data.cycleId)
  const rules=rulesOf(cycle).filter(r=>r.slot===type)
  const match=rules.find(r=>r.item&&r.item===facts.item)??rules.find(r=>r.quality&&r.quality===facts.quality)
  const pendant=pack(facts)===pack(parseFacts(current))?current?.pendant??null:pack(facts)
  const [ruleDirty,markRule]=useState(false)
  const [linkOpen,link]=useState(false)
  const [showId,expandId]=useState(false)
  const idVisible=showId||facts.item!=null||!!parseFacts(current).item||!rules.length||rules.some(r=>r.item)
  const [fields, setFields] = useState(() => fieldsFor(current));
  const [choices, setChoices] = useState(() => draftChoices(initialChoices));
  const initial = useRef(JSON.stringify([fields, choices]));
  const dirty = extraDirty || pendant!==(current?.pendant??null) || JSON.stringify([fields, choices]) !== initial.current;
  const specificDirty = !!pendant || !!(fields.has_constitution_socket || fields.green_stats_ok || fields.base_constitution_override || fields.name || fields.note)
    || JSON.stringify(choices) !== JSON.stringify(draftChoices());
  useLayoutEffect(() => { onDirty?.(dirty||ruleDirty); return () => onDirty?.(false); }, [dirty,ruleDirty, onDirty]);
  useEffect(() => { onSpecificDirty?.(specificDirty); }, [specificDirty, onSpecificDirty]);
  const equipId=useRef<HTMLInputElement>(null)
  const morePanel=useRef<HTMLDetailsElement>(null)
  const [priorGrade,rememberGrade]=useState(facts.item?fields.grade:'')
  const [priorItem,rememberItem]=useState<number|undefined>(facts.item)
  const originalQuality=useRef(facts.quality)
  const itemReview=priorItem!=null&&priorItem!==facts.item
  function baseline(item=facts.item,quality=facts.quality,grade=fields.grade){
    originalQuality.current=quality
    rememberItem(item);rememberGrade(item?grade:'')
  }
  const [diff,setDiff]=useState<{rows:string[][];accept:(labels:Set<string>)=>void}>()
  function changeItem(item?:number){
    if(item===facts.item)return
    setGradeHint("")
    setFacts({item,quality:priorItem==null?facts.quality:item===priorItem?originalQuality.current:undefined})
  }
  function applyInfo(x:Info|{id:number;subtype?:undefined}){
    const replacing=priorItem!=null&&priorItem!==x.id
    if(x.subtype==null||(itemReview&&x.id===priorItem)){
      changeItem(x.id)
      return
    }
    if(replacing&&!confirm('换为 #'+x.id+' '+x.name+'？清除原品质、名称、属性、体质覆盖、附加及备注。保留数量与周期。'))return
    const base=replacing?{...fieldsFor(null),cycle_origin_id:fields.cycle_origin_id}:fields
    const display=(v:string)=>({true:'是',false:'否',normal:'非橙色',orange:'橙色'} as Record<string,string>)[v]??v
    const conflicts:string[][]=[]
    const resolve=(selected?:Set<string>)=>{
      function merge(label:string,old:string,value:unknown){
        if(value==null||value==='')return old
        const next=String(value)
        if(!old||old===next)return next
        if(!selected)conflicts.push([label,display(old),display(next)])
        return selected?.has(label)?next:old
      }
      const quality=(merge('品质',replacing?'':facts.quality??'',x.quality)||undefined) as Quality|undefined
      const grade=merge('真实品级',base.grade,x.grade)
      const next={...base,grade,name:merge('名称',base.name,x.name),green_stats_ok:merge('绿字达标',base.green_stats_ok,x.green),has_constitution_socket:merge('体质孔',base.has_constitution_socket,x.socket)}
      if(!selected&&conflicts.length){setDiff({rows:conflicts,accept:resolve});return}
      if(replacing)setChoices(draftChoices())
      setFields(next)
      setFacts({item:x.id,quality})
      if(replacing||priorItem==null)baseline(x.id,quality,grade)
      else originalQuality.current=quality
      setGradeHint('已带入 #'+x.id+' '+x.name+' 可用资料，保存前可调整。'+(x.previous_quality?'自动品质有变化，请核实。':''))
    }
    resolve()
  }
  const gradeReview=!!priorGrade&&priorGrade!==fields.grade
  const previousType = useRef(type);
  useEffect(() => {
    if (previousType.current !== type) {
      setFields(old => ({ ...old, catalog_constitution:null, has_constitution_socket: '', green_stats_ok: '', base_constitution_override: '', name: '', note: '' }));
      setChoices(draftChoices());
      rememberGrade('');rememberItem(undefined);expandId(false);setFacts({}); setGradeHint(''); previousType.current = type;
    }
  }, [type]);
  const cycleId = fields.cycle_origin_id;
  const [gradeHint,setGradeHint]=useState('');
  function changeGrade(grade:string) {
    if(grade===fields.grade)return;
    if(priorGrade){
      setFields({...fields,grade})
      return
    }
    if(fields.catalog_constitution!=null||fields.base_constitution_override) setGradeHint('品级已变，已清除原装备基础体质及覆盖值，请核对。');
    setFields({...fields,grade,catalog_constitution:null,base_constitution_override:''});
  }
  const actualGrade = Number(fields.grade) || undefined;
  const [detailsOpen, setDetailsOpen] = useState(false);
;

  const socketApplicable = type !== 'ring';
  const invalidId=facts.item!=null&&(!Number.isInteger(facts.item)||facts.item<1||facts.item>2147483647)
  const issue=invalidId?'装备编号须为 1～2147483647 的整数':gradeReview||itemReview?'请确认装备更改方式':invalidDetail(fields,choices,type==='weapon')
  const changed = !!issue || !current || pendant!==(current?.pendant??null) || JSON.stringify(fields) !== JSON.stringify(fieldsFor(current)) || JSON.stringify(serializeChoices(choices)) !== JSON.stringify(serializeChoices(draftChoices(initialChoices)));
  const canCopyLast = allowCopy && lastEquipment?.equipment_type === type && (!initialGrade || initialGrade === lastEquipment.actual_grade);
  function copyEquipment(equipment: Template) {
    if (dirty && !window.confirm('复制会替换本次未保存的录入，确定继续？')) return;
    setGradeHint('');
    const copied=parseFacts(equipment)
    rememberGrade(copied.item?String(equipment.actual_grade):'');rememberItem(copied.item);originalQuality.current=copied.quality
    setFields(fieldsFor(equipment));setFacts(copied);
    setChoices(draftChoices());
  }
  function correctionPreview(){
    if(issue||!correction||!changed||!actualGrade)return null
    const {quantity,baseline,items}=correction
    if(!Number.isInteger(quantity)||quantity<1||baseline&&quantity>baseline.quantity)return null
    const next={...equipmentInput(fields,type),pendant}
    const match=items.find(row=>row.id!==baseline?.id&&
      (Object.keys(next) as (keyof EquipmentInput)[]).every(key=>(row.equipment[key]??null)===(next[key]??null))&&
      JSON.stringify(draftChoices(row.choices))===JSON.stringify(draftChoices(serializeChoices(choices))))
    if(!baseline)return match?<div role="status" className="buff-sum">合并同配置 · {match.quantity} + {quantity} → {match.quantity+quantity} 件</div>:null
    return <div className="buff-sum" role="status"><b>更正后</b>
      <span>原配置 {baseline.label} × {baseline.quantity-quantity}</span>
      <span>{match?'合并至已有配置':'新配置'} {actualGrade} 品 × {(match?.quantity??0)+quantity}</span>
    </div>
  }
  return <form onSubmit={e => { e.preventDefault();
    if(diff||lockSave||ruleDirty)return; if(issue){e.currentTarget.querySelector('details')?.setAttribute('open','');return}
    const more=(e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='continue';
    void run(async () => {
    const equipment = equipmentInput(fields, type);
    await onSave({...equipment,pendant}, serializeChoices(choices));
  }, success, more && onContinue ? ()=>onContinue(Number(fields.grade),cycleId) : savedClose ?? close); }}>
    <fieldset disabled={pending}>
      {diff&&<dialog className="confirm-risk fact-review" aria-label="核对装备资料" ref={el=>{if(el&&!el.open)el.showModal()}} onCancel={e=>{e.stopPropagation();setDiff(undefined)}} onKeyDown={e=>e.stopPropagation()}>
       <b>勾选采用新值，未勾选保留原值</b>
       {diff.rows.map(([label,before,after])=><p key={label}><label className="check"><input type="checkbox" value={label}/>{label}　{before} → {after}</label></p>)}
       <button type="button" onClick={()=>setDiff(undefined)}>全部取消</button>
       <button type="button" onClick={e=>{diff.accept(new Set(Array.from(e.currentTarget.closest('dialog')!.querySelectorAll<HTMLInputElement>('input:checked'),x=>x.value)));setDiff(undefined)}}>应用并补空</button>
      </dialog>}
      {description && <p className="hint">{description}</p>}
      {leadingFields}
      {onContinue&&data.grades.length>0&&<div className="button-row recent-grade">已用品级{data.grades.slice(0,5).map(g=><button key={g} type="button" aria-pressed={String(g)===fields.grade} onClick={()=>changeGrade(String(g))}>{g}</button>)}</div>}
      {allowCopy && type && <div className="equipment-copy">
        {canCopyLast && <button type="button" onClick={() => copyEquipment(lastEquipment)}>复制上一条</button>}
      </div>}
      <div className="form-grid">
        <label>真实品级<GradeOptions data={data}/><input aria-label="真实品级" type="number" min="1" max="2147483647" list="used-grades" required value={fields.grade} onChange={e=>changeGrade(e.target.value)}/></label>
        <label>原周期<Origin data={data} label="原周期" value={cycleId} change={id=>{setFields({...fields,cycle_origin_id:id})}}/></label>
        {type&& (socketApplicable ? <BinaryChoice title="是否有体质孔" value={fields.has_constitution_socket} yes="有" no="无" onChange={value => {setFields({ ...fields, has_constitution_socket: value })}}/> : <p className="fixed-field"><span>体质孔</span><strong>戒指无体质孔</strong></p>)}
        {type&&<BinaryChoice title="绿字是否达标" value={fields.green_stats_ok} yes="达标" no="未达标" hint="内防＋外防＋加速" onChange={value => setFields({ ...fields, green_stats_ok: value })}/> }
      </div>
      {type&&<details className="eq-panel" key={type} open={!!rules.length||!!current?.pendant||undefined} onToggle={e=>link(e.currentTarget.open)}>
       <summary>关联装备 · {match?'按 '+match.grade+' 品比较':facts.item?'#'+facts.item:facts.quality==='orange'?'橙色，按真实品级':'未关联，按真实品级'}</summary>
       <div className="eq-line">
        <label>装备品质<select value={facts.quality??''} onChange={e=>{const quality=e.target.value as Quality||undefined;if(!itemReview&&facts.item){if(priorItem==null)baseline(facts.item,quality);else originalQuality.current=quality};setFacts({...facts,quality})}}><option value="">未填写</option><option value="orange">橙色</option><option value="normal">非橙色</option></select></label>
        {idVisible?<label>装备编号<input ref={equipId} className="eq-id" type="number" min="1" max="2147483647" inputMode="numeric" value={facts.item==null?'':Number.isNaN(facts.item)?'':facts.item} onChange={e=>changeItem(e.target.validity.badInput?NaN:e.target.value?Number(e.target.value):undefined)}/></label>:<button type="button" onClick={()=>expandId(true)}>关联编号 / 查询</button>}
       </div>
       {linkOpen&&idVisible&&<Lookup key={type} data={data} slot={type} id={String(facts.item??'')} shortcuts={rules.filter(r=>r.item)} apply={applyInfo}/>}
       <small>{facts.item&&!facts.quality&&rules.some(r=>r.quality)&&!match?'请核实品质，比较可能受影响':(fields.grade||'真品未填')+(match&&match.grade!==Number(fields.grade)?' · 按 '+match.grade+' 比较':'')+' · '+(match?.item?'指定装备':match?'部位与品质':facts.item?'按真实品级':'未关联编号，不匹配单件例外')}</small>
       {current&&!!facts.item&&dirty&&<small>先保存或取消更正，再编辑规则</small>}
       {current&&!!facts.item&&cycle&&!dirty&&<GradeRules cycle={cycle} run={run} data={data} dirty={markRule} disabled={pending} quick={{slot:type,item:facts.item,quality:facts.quality}}/>}
      </details>}
       {!invalidId&&(gradeReview||itemReview)&&<div className="buff-sum">装备 {itemReview&&!facts.item&&"解除编号，保留其他配置，品质请重新确认。"}{gradeReview&&priorGrade+' → '+fields.grade+' 品 '}{itemReview&&'编号 '+priorItem+' → '+(facts.item??'未填')}

        <button type="button" onClick={()=>{baseline()}}>仅纠错，已核实原资料</button>
        <button type="button" onClick={()=>{rememberGrade('');rememberItem(undefined);if(itemReview){rememberGrade(fields.grade);rememberItem(facts.item);originalQuality.current=undefined}setFacts({item:itemReview?facts.item:undefined});setChoices(draftChoices());setFields({...fieldsFor(null),grade:fields.grade,cycle_origin_id:cycleId})}}>换件，清空原配置及确认</button>
      </div>}
      {gradeHint&&<small role="status">{gradeHint}</small>}
      {type&&<details ref={morePanel} className="optional-fields menu-disclosure" onToggle={e => setDetailsOpen(e.currentTarget.open)}><summary>更多信息</summary>

        <div className="form-grid">
          <label>装备名称（可空）<input aria-label="装备名称" maxLength={100} value={fields.name} onChange={e => setFields({ ...fields, name: e.target.value })}/></label>

        </div>
        <ChoicesFields value={choices} onChange={setChoices} weapon={type==='weapon'}/>
        <label className="note-field">备注<textarea aria-label="备注" maxLength={2000} rows={2} value={fields.note} onChange={e => setFields({ ...fields, note: e.target.value })}/></label>
      </details>}
       {issue&&<p role="alert" className="error">{issue}{(invalidId||!gradeReview&&!itemReview)&&<button type="button" onClick={()=>{
        if(invalidId){const el=equipId.current;if(el){el.closest('details')!.open=true;el.focus()};return}
        const panel=morePanel.current
        if(!panel)return
        panel.open=true
        const control=panel.querySelector<HTMLElement>('input:invalid,select:invalid,textarea:invalid')
        control?.focus();control?.scrollIntoView({block:'center'})
      }}>定位输入</button>}</p>}
      {correctionPreview()}
      {onContinue&&<small>保存并继续仅保留品级和原周期，下一件重新选择部位和属性。</small>}
      <div className="dialog-actions"><button type="button" onClick={close}>取消</button><button className="primary" disabled={lockSave || !!issue || !type || !actualGrade || !cycleId || !changed}>{submitLabel}</button>{onContinue&&<button value="continue" disabled={!!issue||!type||!actualGrade||!cycleId}>保存并继续</button>}</div>
    </fieldset>
  </form>;
}
