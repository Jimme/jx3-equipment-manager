import { GradeOptions, Origin } from './GradeFields';
import type { ReactNode } from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { api } from './api';
import { equipmentInput } from './batchFields';
import { ChoicesFields, draftChoices, serializeChoices } from './ChoicesFields';
import type { Data, EquipmentChoices, EquipmentInput, Run, Template } from './types';

export function BinaryChoice({ title, value, yes, no, hint, onChange }: { title: string; value: string; yes: string; no: string; hint?: string; onChange: (value: string) => void }) {
  const name = useId();
  return <fieldset className="binary-choice" aria-describedby={hint ? `${name}-hint` : undefined}>
    <legend>{title}</legend>
    <div>
      {[['true', yes], ['false', no]].map(([option, label]) =>
        <label key={option}><input type="radio" name={name} value={option} checked={value === option} required onChange={() => onChange(option)}/>{label}</label>
      )}
    </div>
    {hint && <small id={`${name}-hint`}>{hint}</small>}
  </fieldset>;
}

type Props = {
  data: Data; type: string; current?: Template | null; initialChoices?: EquipmentChoices | null; initialGrade?: number; initialCycle?:string; onContinue?:(grade:number,cycle:string)=>void;
  pending: boolean; run: Run; close: () => void; savedClose?: () => void;
  onSave: (equipment: EquipmentInput, choices: EquipmentChoices) => Promise<unknown>;
  lastEquipment?: Template | null; description?: string; leadingFields?: ReactNode; actions?: ReactNode;
  allowCopy?: boolean;
  onDirty?: (dirty: boolean) => void; onSpecificDirty?: (dirty: boolean) => void; extraDirty?: boolean;
  submitLabel?: string; success?: string;
};

export function EquipmentForm({ data, type, current = null, initialChoices = null, initialGrade, initialCycle, onContinue, pending, run, close, savedClose, onSave, lastEquipment, description, leadingFields, actions, allowCopy = true, onDirty, onSpecificDirty, extraDirty = false, submitLabel = '保存装备', success = '装备已保存' }: Props) {
  const fieldsFor = (t: Template | null) => ({
    grade:String(t?.actual_grade ?? initialGrade ?? ''), cycle_origin_id:t?.cycle_origin_id ?? initialCycle ?? data.cycleId, catalog_constitution:t?.catalog_constitution ?? null, has_constitution_socket:t?String(t.has_constitution_socket):'',green_stats_ok:t?String(t.green_stats_ok):'',
    base_constitution_override: t?.base_constitution_override?.toString() ?? '', name: t?.name ?? '', note: t?.note ?? '',
  });
  const [fields, setFields] = useState(() => fieldsFor(current));
  const [choices, setChoices] = useState(() => draftChoices(initialChoices));
  const initial = useRef(JSON.stringify([fields, choices]));
  const dirty = extraDirty || JSON.stringify([fields, choices]) !== initial.current;
  const specificDirty = !!(fields.has_constitution_socket || fields.green_stats_ok || fields.base_constitution_override || fields.name || fields.note)
    || JSON.stringify(choices) !== JSON.stringify(draftChoices());
  useEffect(() => { onDirty?.(dirty); return () => onDirty?.(false); }, [dirty, onDirty]);
  useEffect(() => { onSpecificDirty?.(specificDirty); }, [specificDirty, onSpecificDirty]);
  const previousType = useRef(type);
  useEffect(() => {
    if (previousType.current !== type) {
      setFields(old => ({ ...old, catalog_constitution:null, has_constitution_socket: '', green_stats_ok: '', base_constitution_override: '', name: '', note: '' }));
      setChoices(draftChoices());
      previousType.current = type;
    }
  }, [type]);
  const cycleId = fields.cycle_origin_id;
  const [gradeHint,setGradeHint]=useState('');
  function changeGrade(grade:string) {
    if(grade===fields.grade)return;
    if(fields.catalog_constitution!=null||fields.base_constitution_override) setGradeHint('品级已变，已清除原装备基础体质及覆盖值，请核对。');
    setFields({...fields,grade,catalog_constitution:null,base_constitution_override:''});
  }
  const actualGrade = Number(fields.grade) || undefined;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [baseDefault, setBaseDefault] = useState<{ value: number | null; status: string } | null>(null);
  useEffect(() => {
    let active = true;
    setBaseDefault(null);
    const grade = actualGrade;
    if (!detailsOpen || !type || !cycleId || grade === undefined) return;
    const timer=window.setTimeout(() => { api<{value:number|null;status:string}>(`/cycles/${cycleId}/base-stat?actual_grade=${grade}&equipment_type=${type}`).then(value=>{if(active)setBaseDefault(value);}).catch(()=>{if(active)setBaseDefault({value:null,status:'unavailable'});}); },150);
    return () => {active=false;window.clearTimeout(timer);};
  },[detailsOpen,cycleId,actualGrade,type]);
  const socketApplicable = type !== 'ring';
  const [templates, setTemplates] = useState<Template[]>([]);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyError, setCopyError] = useState('');
  const [copyRead, setCopyRead] = useState(0);
  const [includeHistory, setIncludeHistory] = useState(false);
  useEffect(() => {
    let active = true;
    setTemplates([]);
    if (copyOpen && allowCopy) {
      setCopyError('');
      api<Template[]>(`/templates?equipment_type=${type}&include_history=${includeHistory}`).then(items => { if (active) setTemplates(items.filter(item => !initialGrade || item.actual_grade === initialGrade)); })
        .catch(error => { if (active) setCopyError(error.message); });
    }
    return () => { active = false; };
  }, [copyOpen, allowCopy, type, copyRead, includeHistory, initialGrade]);
  const changed = !current || JSON.stringify(fields) !== JSON.stringify(fieldsFor(current)) || JSON.stringify(choices) !== JSON.stringify(draftChoices(initialChoices));
  const canCopyLast = allowCopy && lastEquipment?.equipment_type === type && (!initialGrade || initialGrade === lastEquipment.actual_grade);
  function copyEquipment(equipment: Template) {
    if (dirty && !window.confirm('复制会替换本次未保存的录入，确定继续？')) return;
    setGradeHint('');
    setFields(fieldsFor(equipment));
    setChoices(draftChoices());
  }
  return <form onSubmit={e => { e.preventDefault();
    const more=(e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='continue';
    void run(async () => {
    const equipment = equipmentInput(fields, type);
    await onSave(equipment, serializeChoices(choices));
  }, success, more && onContinue ? ()=>onContinue(Number(fields.grade),cycleId) : savedClose ?? close); }}>
    <fieldset disabled={pending}>
      {description && <p className="hint">{description}</p>}
      {leadingFields}
      {onContinue&&data.grades.length>0&&<div className="button-row recent-grade">已用品级{data.grades.slice(0,5).map(g=><button key={g} type="button" aria-pressed={String(g)===fields.grade} onClick={()=>changeGrade(String(g))}>{g}</button>)}</div>}
      {allowCopy && type && <div className="equipment-copy">
        {canCopyLast && <button type="button" onClick={() => copyEquipment(lastEquipment)}>复制上一条</button>}
        <details className="menu-disclosure" onToggle={e => setCopyOpen(e.currentTarget.open)}><summary>复制已有装备</summary>
          <label className="check"><input type="checkbox" checked={includeHistory} onChange={e => setIncludeHistory(e.target.checked)}/>包含历史模板（默认仅显示仍有穿戴、库存或掉落的装备）</label>
          {copyError && <p role="alert">{copyError}<button type="button" onClick={() => setCopyRead(value => value + 1)}>重试读取</button></p>}
          <label>从已有装备复制<select aria-label="从已有模板复制" value="" onChange={e => { const template = templates.find(t => t.id === e.target.value); if (template) copyEquipment(template); }}>
            <option value="">选择此部位的装备…</option>
            {templates.map(t => <option key={t.id} value={t.id}>{t.name || '未命名'} · {t.actual_grade} 品 · {t.has_constitution_socket ? '有孔' : '无孔'} / {t.green_stats_ok ? '绿字达标' : '绿字未达标'}</option>)}
          </select></label>
        </details>
      </div>}
      <div className="form-grid">
        <label>真实品级<GradeOptions data={data}/><input aria-label="真实品级" type="number" min="1" max="2147483647" list="used-grades" required value={fields.grade} onChange={e=>changeGrade(e.target.value)}/></label>
        <label>原周期<Origin data={data} label="原周期" value={cycleId} change={id=>setFields({...fields,cycle_origin_id:id})}/></label>
        {type&& (socketApplicable ? <BinaryChoice title="是否有体质孔" value={fields.has_constitution_socket} yes="有" no="无" onChange={value => setFields({ ...fields, has_constitution_socket: value })}/> : <p className="fixed-field"><span>体质孔</span><strong>戒指无体质孔</strong></p>)}
        {type&&<BinaryChoice title="绿字是否达标" value={fields.green_stats_ok} yes="达标" no="未达标" hint="内防＋外防＋加速" onChange={value => setFields({ ...fields, green_stats_ok: value })}/> }
      </div>
      {gradeHint&&<small role="status">{gradeHint}</small>}
      {type&&<details className="optional-fields menu-disclosure" onToggle={e => setDetailsOpen(e.currentTarget.open)}><summary>更多信息</summary>
        <h3>{type === 'weapon' ? '附魔与五彩石' : '附魔'}</h3><ChoicesFields value={choices} onChange={setChoices} weapon={type === 'weapon'} cycleId={cycleId} equipmentType={type}/>
        <div className="form-grid">
          <label>装备名称（可空）<input aria-label="装备名称" maxLength={100} value={fields.name} onChange={e => setFields({ ...fields, name: e.target.value })}/></label>
          <label>基础体质覆盖（可空）<input aria-label="基础体质覆盖" type="number" min="0" max="2147483647" value={fields.base_constitution_override} onChange={e => setFields({ ...fields, base_constitution_override: e.target.value })}/><small className="base-default">装备基础：{fields.catalog_constitution ?? '未知'}，周期默认：{baseDefault?.status === 'known' ? baseDefault.value : baseDefault?.status === 'unavailable' ? '读取失败，请稍后重试' : '未录入'}；留空优先用装备基础值，其次用周期默认。</small></label>
        </div>
        <label className="note-field">备注<textarea aria-label="备注" maxLength={2000} rows={2} value={fields.note} onChange={e => setFields({ ...fields, note: e.target.value })}/></label>
      </details>}
      <div className="dialog-actions">{actions}<button type="button" onClick={close}>取消</button><button className="primary" disabled={!type || !actualGrade || !cycleId || !changed}>{submitLabel}</button>{onContinue&&<button value="continue" disabled={!type||!actualGrade||!cycleId}>保存并继续</button>}</div>
    </fieldset>
  </form>;
}
