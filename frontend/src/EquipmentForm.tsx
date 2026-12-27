import { PendantEditor, parseFacts, pack } from './Pendant'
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
  const pendant=type==='pendant'?pack(facts):null
  const [fields, setFields] = useState(() => fieldsFor(current));
  const [choices, setChoices] = useState(() => draftChoices(initialChoices));
  const initial = useRef(JSON.stringify([fields, choices]));
  const dirty = extraDirty || pendant!==(current?.pendant??null) || JSON.stringify([fields, choices]) !== initial.current;
  const specificDirty = !!pendant || !!(fields.has_constitution_socket || fields.green_stats_ok || fields.base_constitution_override || fields.name || fields.note)
    || JSON.stringify(choices) !== JSON.stringify(draftChoices());
  useLayoutEffect(() => { onDirty?.(dirty); return () => onDirty?.(false); }, [dirty, onDirty]);
  useEffect(() => { onSpecificDirty?.(specificDirty); }, [specificDirty, onSpecificDirty]);
  const morePanel=useRef<HTMLDetailsElement>(null)
  const [priorGrade,rememberGrade]=useState('')
  const [priorItem,rememberItem]=useState<number>()
  const itemReview=priorItem!=null&&priorItem!==facts.item
  function beginItem(){
    if(priorItem==null&&facts.item!=null&&facts.item>0&&Number.isInteger(facts.item))rememberItem(facts.item)
  }
  const gradeReview=!!priorGrade&&priorGrade!==fields.grade
  const previousType = useRef(type);
  useEffect(() => {
    if (previousType.current !== type) {
      setFields(old => ({ ...old, catalog_constitution:null, has_constitution_socket: '', green_stats_ok: '', base_constitution_override: '', name: '', note: '' }));
      setChoices(draftChoices());
      rememberGrade('');rememberItem(undefined);setFacts({}); previousType.current = type;
    }
  }, [type]);
  const cycleId = fields.cycle_origin_id;
  const [gradeHint,setGradeHint]=useState('');
  function changeGrade(grade:string) {
    if(grade===fields.grade)return;
    if(type==='pendant'&&(priorGrade||specificDirty||fields.catalog_constitution!=null)){
      if(!priorGrade)rememberGrade(fields.grade)
      setFields({...fields,grade})
      return
    }
    if(fields.catalog_constitution!=null||fields.base_constitution_override) setGradeHint('品级已变，已清除原装备基础体质及覆盖值，请核对。');
    setFacts({quality:facts.quality,confirmed:facts.confirmed});setFields({...fields,grade,catalog_constitution:null,base_constitution_override:''});
  }
  const actualGrade = Number(fields.grade) || undefined;
  const [detailsOpen, setDetailsOpen] = useState(false);
;

  const socketApplicable = type !== 'ring';
  const invalidFact=[facts.level,facts.gain,facts.holes,facts.item,facts.limit].some(x=>x!=null&&(!Number.isInteger(x)||x<0||x>2147483647))
  const invalidId=facts.item!=null&&(!Number.isInteger(facts.item)||facts.item<1||facts.item>2147483647)
  const issue=
    invalidId?'装备编号须为 1～2147483647 的整数':gradeReview||itemReview?'请确认腰坠更改方式':
    facts.holes!=null&&(!Number.isInteger(facts.holes)||facts.holes<1||facts.holes>3)?'体质孔数须为 1～3 的整数':
    invalidFact||(facts.level??0)>8||(facts.limit??0)>8?'精炼等级与上限须为 0～8 的整数，增量须为非负整数':
    facts.level===0&&!!facts.gain?'未精炼时增量只能为 0':invalidDetail(fields,choices,type==='weapon') ||
    ((facts.level==null)!==(facts.gain==null)?'精炼等级与增量需要一起填写':facts.level!=null&&facts.limit!=null&&facts.level>facts.limit?'精炼超过上限':'')
  const changed = !!issue || !current || pendant!==(current?.pendant??null) || JSON.stringify(fields) !== JSON.stringify(fieldsFor(current)) || JSON.stringify(serializeChoices(choices)) !== JSON.stringify(serializeChoices(draftChoices(initialChoices)));
  const canCopyLast = allowCopy && lastEquipment?.equipment_type === type && (!initialGrade || initialGrade === lastEquipment.actual_grade);
  function copyEquipment(equipment: Template) {
    if (dirty && !window.confirm('复制会替换本次未保存的录入，确定继续？')) return;
    setGradeHint('');
    rememberGrade("");rememberItem(undefined);setFields(fieldsFor(equipment));setFacts(parseFacts(equipment));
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
    if(lockSave)return; if(issue){e.currentTarget.querySelector('details')?.setAttribute('open','');return}
    const more=(e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='continue';
    void run(async () => {
    const equipment = equipmentInput(fields, type);
    await onSave({...equipment,pendant}, serializeChoices(choices));
  }, success, more && onContinue ? ()=>onContinue(Number(fields.grade),cycleId) : savedClose ?? close); }}>
    <fieldset disabled={pending}>
      {description && <p className="hint">{description}</p>}
      {leadingFields}
      {onContinue&&data.grades.length>0&&<div className="button-row recent-grade">已用品级{data.grades.slice(0,5).map(g=><button key={g} type="button" aria-pressed={String(g)===fields.grade} onClick={()=>changeGrade(String(g))}>{g}</button>)}</div>}
      {allowCopy && type && <div className="equipment-copy">
        {canCopyLast && <button type="button" onClick={() => copyEquipment(lastEquipment)}>复制上一条</button>}
      </div>}
      <div className="form-grid">
        <label>真实品级<GradeOptions data={data}/><input aria-label="真实品级" type="number" min="1" max="2147483647" list="used-grades" required value={fields.grade} onChange={e=>changeGrade(e.target.value)}/></label>
        <label>原周期<Origin data={data} label="原周期" value={cycleId} change={id=>{setFacts({...facts,confirmed:undefined});setFields({...fields,cycle_origin_id:id})}}/></label>
        {type&& (socketApplicable ? <BinaryChoice title="是否有体质孔" value={fields.has_constitution_socket} yes="有" no="无" onChange={value => {if(value!=='true')setFacts({...facts,holes:undefined});setFields({ ...fields, has_constitution_socket: value })}}/> : <p className="fixed-field"><span>体质孔</span><strong>戒指无体质孔</strong></p>)}
        {type&&<BinaryChoice title="绿字是否达标" value={fields.green_stats_ok} yes="达标" no="未达标" hint="内防＋外防＋加速" onChange={value => setFields({ ...fields, green_stats_ok: value })}/> }
      </div>
       {!invalidId&&(gradeReview||itemReview)&&<div className="buff-sum">腰坠 {gradeReview&&priorGrade+' → '+fields.grade+' 品 '}{itemReview&&'编号 '+priorItem+' → '+(facts.item??'未填')}

        <button type="button" onClick={()=>{rememberGrade('');rememberItem(undefined)}}>仅纠错，已核实原资料</button>
        <button type="button" onClick={()=>{rememberGrade('');rememberItem(undefined);setFacts({item:itemReview?facts.item:undefined});setChoices(draftChoices());setFields({...fieldsFor(null),grade:fields.grade,cycle_origin_id:cycleId})}}>换件，清空原配置及确认</button>
      </div>}
      {gradeHint&&<small role="status">{gradeHint}</small>}
      {type&&<details ref={morePanel} className="optional-fields menu-disclosure" onToggle={e => setDetailsOpen(e.currentTarget.open)}><summary>更多信息</summary>

        <div className="form-grid">
          <label>装备名称（可空）<input aria-label="装备名称" maxLength={100} value={fields.name} onChange={e => setFields({ ...fields, name: e.target.value })}/></label>

        </div>
        {type==='pendant'&&<label>白字基础体质<input type="number" min="0" max="2147483647" value={fields.base_constitution_override} onChange={e=>setFields({...fields,base_constitution_override:e.target.value})}/></label>}
        {type==='pendant'&&<PendantEditor facts={facts} change={setFacts} beginItem={beginItem} socket={fields.has_constitution_socket==='true'}/>}
        <ChoicesFields value={choices} onChange={setChoices} weapon={type==='weapon'}/>
        <label className="note-field">备注<textarea aria-label="备注" maxLength={2000} rows={2} value={fields.note} onChange={e => setFields({ ...fields, note: e.target.value })}/></label>
      </details>}
       {issue&&<p role="alert" className="error">{issue}{(invalidId||!gradeReview&&!itemReview)&&<button type="button" onClick={()=>{
        const panel=morePanel.current
        if(!panel)return
        panel.open=true
        const inputs=panel.querySelectorAll<HTMLInputElement>('.pendant-grid input[type=number]')
        const control=panel.querySelector<HTMLElement>('input:invalid,select:invalid,textarea:invalid')??inputs[facts.level==null||facts.level>(facts.limit??8)?2:3]
        control?.focus();control?.scrollIntoView({block:'center'})
      }}>定位输入</button>}</p>}
      {correctionPreview()}
      {onContinue&&<small>保存并继续仅保留品级和原周期，下一件重新选择部位和属性。</small>}
      <div className="dialog-actions"><button type="button" onClick={close}>取消</button><button className="primary" disabled={lockSave || !!issue || !type || !actualGrade || !cycleId || !changed}>{submitLabel}</button>{onContinue&&<button value="continue" disabled={!!issue||!type||!actualGrade||!cycleId}>保存并继续</button>}</div>
    </fieldset>
  </form>;
}
