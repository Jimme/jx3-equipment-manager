import {GradeOptions,Origin} from './GradeFields';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { MingyiImport } from './MingyiImport';
import { equipmentInput, fieldsFor, focusBatchDetail, invalidDetail, socketApplicable, type Fields } from './batchFields';
import { BatchChanges, type Preview } from './BatchChanges';
import { ChoicesFields, choiceSummary, draftChoices, serializeChoices, type ChoicesDraft } from './ChoicesFields';
import { requestId } from './requestId';
import type { Character, DailyData, Data, Matrix, Run, Template, Workspace } from './types';

type Action = 'keep' | 'edit' | 'new' | 'warehouse' | 'clear';
type Row = { slot: string; selected: boolean; action: Action; version: number; fields: Fields; gradeOverride: boolean; choices: ChoicesDraft; warehouseId: string; stockVersion: number };

export function BatchEquipmentEditor({ directImport, data, character, run, pending, close, savedClose, onDirty }: {
  directImport:boolean; data: Data; character: Character; run: Run; pending: boolean; close: () => void; savedClose: () => void; onDirty: (dirty: boolean) => void;
}) {
  const [working, setWorking] = useState(data);
  const [importing, setImporting] = useState(directImport);
  const currentCell = (slot: string) => working.matrix!.cells[character.id][slot];
  const initialRow = (slot: string, matrix = working.matrix!): Row => {
    const cell = matrix.cells[character.id][slot];
    return { slot, selected: false, action: 'keep', version: cell.version, fields: {...fieldsFor(cell.equipment),cycle_origin_id:cell.equipment?.cycle_origin_id ?? working.cycleId},
      gradeOverride: false, choices: draftChoices(cell.choices), warehouseId: '', stockVersion: 0 };
  };
  const [rows, setRows] = useState<Row[]>(() => data.workspace.slots.map(slot => initialRow(slot.key)));
  const [uniform, setUniform] = useState({ grade: '', cycle:'', socket: '', green: '' });
  const [copySlot, setCopySlot] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [operationId, setOperationId] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const dirty = rows.some(row => row.action !== 'keep');
  const hasChanges = rows.some(row => row.selected && row.action !== 'keep');
  useEffect(() => { onDirty(dirty); return () => onDirty(false); }, [dirty, onDirty]);
  const warehouse = useMemo(() => new Map(working.daily!.warehouse.map(item => [item.id, item])), [working.daily]);
  const chosen = rows.filter(row => row.selected);
  const hasEquipment = rows.some(row => !!currentCell(row.slot).equipment);
  const uniformScope = chosen.length
    ? `套用 ${chosen.filter(row => !row.gradeOverride && row.action !== 'warehouse' && row.action !== 'clear').length} 个勾选部位`
    : dirty ? '先勾选要套用的部位' : hasEquipment ? '套用已穿戴部位' : '套用全部 12 个部位';
  const typeFor = (slot: string) => slot.startsWith('ring') ? 'ring' : slot;
  const hasSocket = (row: Row) => socketApplicable(typeFor(row.slot));
  function update(slot: string, values: Partial<Row>) {
    setRows(old => old.map(row => row.slot === slot ? { ...row, ...values } : row));
  }
  function field(row: Row, values: Partial<Fields>) {
    update(row.slot, { ...manualRow(row), selected: true, fields: { ...row.fields, ...values } });
  }
  function changeAction(row: Row, action: Action) {
    const fresh = initialRow(row.slot);
    if (action === 'new') {
      update(row.slot, { ...fresh, selected: true, action, fields: { ...fieldsFor(null), cycle_origin_id: working.cycleId, grade: uniform.grade }, choices: draftChoices() });
    } else {
      update(row.slot, { ...fresh, selected: action !== 'keep', action });
    }
  }
  function manualRow(row: Row): Row {
    if (row.action !== 'keep') return row;
    return { ...row, action: currentCell(row.slot).equipment ? 'edit' : 'new' };
  }
  function chooseScope(scope: 'edit' | 'new' | 'empty') {
    if (scope === 'new' && dirty && !window.confirm('整套换装会重新开始录入所有部位，确定替换现有草稿？')) return;
    setRows(old => old.map(row => {
      const equipped = !!currentCell(row.slot).equipment;
      if (scope === 'edit' && !equipped || scope === 'empty' && equipped) return { ...row, selected: false };
      if (scope !== 'new') return selectRow(row, true);
      return { ...initialRow(row.slot), action: 'new', selected: true,
        fields: { ...fieldsFor(null), cycle_origin_id: working.cycleId, grade: uniform.grade }, choices: draftChoices() };
    }));
  }
  function adoptGrade(row: Row, id: string): Row {
    if (!id || row.gradeOverride || row.action === 'warehouse' || row.action === 'clear' || row.fields.grade === id) return row;
    return { ...manualRow(row), fields: { ...row.fields, catalog_constitution:null, base_constitution_override:'', grade: id } };
  }
  function selectRow(row: Row, selected: boolean): Row {
    return { ...(selected && !row.selected ? adoptGrade(row, uniform.grade) : row), selected };
  }
  function setUniformGrade(id: string) {
    setUniform(old => ({ ...old, grade: id }));
    if (!id) return;
    const autoSelect = !chosen.length && !dirty;
    setRows(old => old.map(row => {
      const selected = row.selected || (autoSelect && (!hasEquipment || !!currentCell(row.slot).equipment));
      return selected ? { ...adoptGrade(row, id), selected } : row;
    }));
  }
  function applyUniform(copy = false) {
    if (!chosen.length) return;
    if (chosen.some(row => row.action === 'warehouse' || row.action === 'clear')) {
      window.alert('统一设置用于手动录入或纠错，请取消勾选仓库穿戴和清除行。'); return;
    }
    const copied = rows.find(row => row.slot === copySlot);
    if (copy && (!copied || copied.action === 'clear' || !copied.fields.grade ||
        (copied.action === 'warehouse' && warehouse.get(copied.warehouseId)?.version !== copied.stockVersion))) {
      window.alert('请选择品级有效的装备行，空行、清除行或失效库存不能复制。');
      return;
    }
    setRows(old => old.map(original => {
      if (!original.selected) return original;
      const row = manualRow(original);
      const fields = { ...row.fields };
      if (copy && copied) {
        if(fields.grade!==copied.fields.grade) {
          fields.catalog_constitution=null;
          fields.base_constitution_override='';
        }
        fields.grade=copied.fields.grade;
        fields.cycle_origin_id=copied.fields.cycle_origin_id;
        if (hasSocket(copied) && hasSocket(row)) fields.has_constitution_socket = copied.fields.has_constitution_socket;
        fields.green_stats_ok = copied.fields.green_stats_ok;
      } else {
        if (uniform.cycle) fields.cycle_origin_id=uniform.cycle;
        if (uniform.socket) fields.has_constitution_socket = uniform.socket;
        if (uniform.green) fields.green_stats_ok = uniform.green;
      }
      return { ...row, fields, gradeOverride: copy || row.gradeOverride };
    }));
  }
  const remaining = rows.filter(row => !row.selected && row.action !== 'keep').length;
  const [partial, setPartial] = useState(false);
  function finish() {
    if (!remaining) return savedClose();
    setPartial(true);
    setPreview(null);
  }
  useEffect(() => {
    if (!partial) return;
    setPartial(false);
    const fresh = data;
    setWorking(fresh);
    if (fresh.matrix?.cells[character.id])
      setRows(old => old.map(row => row.selected ? initialRow(row.slot, fresh.matrix!) : row));
  }, [partial]);
  async function reread() {
    const base = `/accounts/${working.accountId}`;
    const [matrix, daily, workspace, grades] = await Promise.all([
      api<Matrix>(base + '/matrix'), api<DailyData>(base + '/daily?include_gaps=false'), api<Workspace>('/workspace'), api<number[]>('/grades'),
    ]);
    if (!matrix.characters.some(item => item.id === character.id)) throw new Error('角色已移除，请保留草稿并返回核对');
    setWorking(old => ({ ...old, matrix, daily, workspace, grades }));
    setRows(old => old.map(row => row.action === 'keep'
      ? { ...initialRow(row.slot, matrix), selected: row.selected } : row));
    setPreview(null);
  }
  function buildRows() {
    return rows.filter(row => row.selected && row.action !== 'keep').map(row => {
      const base = { slot: row.slot, action: row.action, expected_version: row.version };
      if (row.action === 'clear') return base;
      const choices = serializeChoices(row.choices);
      if (row.action === 'warehouse') return { ...base, warehouse_id: row.warehouseId, expected_stock_version: row.stockVersion, choices };
      const equipment = equipmentInput(row.fields, typeFor(row.slot));
      return { ...base, equipment, choices };
    });
  }
  if (importing) return <MingyiImport data={data.matrix?.cells[character.id]?data:working} {...{character,pending,run,savedClose,onDirty}}
    back={() => {
      setWorking(data);
      setRows(data.workspace.slots.map(slot => initialRow(slot.key,data.matrix!)));
      setUniform({grade:'',cycle:'',socket:'',green:''});
      setExpanded(null);
      setImporting(false);
    }}/>;
  if (preview) return <section aria-label="角色批量预览">
    {remaining > 0 && <p className="replacement-note">另有 {remaining} 行未选草稿，保存后保留在此窗口。</p>}
    <p className="hint">仅应用下列改动。保存前备份，任一冲突则整批不保存。</p>
    <BatchChanges preview={preview} working={working}/>
    <p>合计修改 {preview.changes.length} 个部位，库存取出 {Object.values(preview.deductions).reduce((a, b) => a + b, 0)} 件。</p>
    <div className="dialog-actions"><button disabled={pending} onClick={() => setPreview(null)}>返回修改</button>
      <button disabled={pending} onClick={() => void run(reread, '最新状态已读取，草稿保留，请核对后重新预览', undefined, false)}>读取最新状态核对</button>
      <button className="primary" disabled={pending || preview.unchanged} onClick={() => void run(() => api(
        `/accounts/${working.accountId}/characters/${character.id}/equipment-batch/apply`, 'POST', { request_id: operationId, preview_id: preview.preview_id },
      ), '角色装备已整批保存', finish)}>确认整批保存并备份</button></div>
  </section>;
  return <form className="batch-editor" noValidate onSubmit={event => {
    event.preventDefault();
    const invalid = event.currentTarget.querySelector<HTMLSelectElement>('select:invalid');
    if (invalid) { invalid.reportValidity(); return; }
    void run(async () => {
      for (const row of chosen) {
        if (row.action === 'keep' || row.action === 'clear') continue;
        const message = invalidDetail(row.action === 'warehouse' ? null : row.fields, row.choices, row.slot === 'weapon');
        if (message) {
          setExpanded(row.slot);
          focusBatchDetail();
          throw new Error(working.workspace.slots.find(s => s.key === row.slot)!.name + '：' + message);
        }
      }
      const result = await api<Preview>(`/accounts/${working.accountId}/characters/${character.id}/equipment-batch/preview`, 'POST', { rows: buildRows() });
      setOperationId(requestId()); setPreview(result);
    }, '', undefined, false);
  }}>
    <div className="batch-toolbar">
      <button type="button" disabled={pending} onClick={()=>{
        if (dirty && !window.confirm('切换到茗伊导入会放弃当前手动草稿。取消可保留草稿。确定切换？')) return;
        onDirty(false);
        setImporting(true);
      }}>粘贴茗伊码</button>
      <GradeOptions data={working}/><label className="batch-common-source">统一品级<input type="number" list="used-grades" min="1" max="2147483647" aria-label="批量统一品级" disabled={pending} value={uniform.grade} onChange={e=>setUniformGrade(e.target.value)}/></label>
      <span id="batch-source-scope" className="hint">{uniformScope}</span>
      <button type="button" disabled={pending} onClick={() => chooseScope('new')}>整套换装</button>
      <button type="button" disabled={pending} onClick={() => chooseScope('edit')}>选已穿戴</button>
      <button type="button" disabled={pending} onClick={() => chooseScope('empty')}>选空部位</button>
      <button type="button" disabled={pending} onClick={() => setRows(old => old.map(row => selectRow(row, !old.every(item => item.selected))))}>全选／取消全选</button>
      <details className="batch-tools menu-disclosure"><summary>对勾选行统一设置 · {chosen.length} 行</summary>
      <div className="batch-toolbar">
        <label>统一原周期<select value={uniform.cycle} onChange={e=>setUniform({...uniform,cycle:e.target.value})}><option value="">保留</option>{working.workspace.cycles.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label>统一体质孔<select value={uniform.socket} onChange={e => setUniform({ ...uniform, socket: e.target.value })}><option value="">保留</option><option value="true">有</option><option value="false">无</option></select></label>
        <label>统一绿字<select value={uniform.green} onChange={e => setUniform({ ...uniform, green: e.target.value })}><option value="">保留</option><option value="true">达标</option><option value="false">未达标</option></select></label>
        <button type="button" disabled={pending || !chosen.length || (!uniform.socket && !uniform.green && !uniform.cycle)} onClick={() => applyUniform()}>应用到勾选行</button>
      </div>
      <div className="batch-toolbar"><label>复制通用字段自<select aria-label="复制行字段" value={copySlot} onChange={e => setCopySlot(e.target.value)}><option value="">请选择部位</option>{working.workspace.slots.map(slot => <option key={slot.key} value={slot.key}>{slot.name}</option>)}</select></label>
        <button type="button" disabled={pending || !chosen.length || !copySlot} onClick={() => applyUniform(true)}>复制到勾选行</button></div>
      <p className="hint">复制原周期、品级、孔和绿字；附魔、五彩石及单件体质仍逐行核对。</p>
      <button type="button" disabled={pending} onClick={() => void run(reread, '已读取最新状态，草稿仍保留，请逐行核对差异', undefined, false)}>读取最新状态核对</button>
      </details>
    </div>
    <fieldset disabled={pending}><div className="batch-scroll"><table className="daily-table batch-table">
      <colgroup><col className="batch-part-col"/><col className="batch-action-col"/><col/><col className="batch-grade-col"/><col className="batch-check-col"/><col className="batch-check-col"/></colgroup>
      <thead><tr><th>部位／装备</th><th>操作</th><th>品级</th><th>原周期</th><th>有体质孔</th><th>绿字达标</th></tr></thead>
      <tbody>{rows.map(row => {
        const name = working.workspace.slots.find(slot => slot.key === row.slot)!.name;
        const cell = currentCell(row.slot);
        const manual = row.action !== 'warehouse' && row.action !== 'clear';
        const required = row.selected && row.action !== 'keep';
        const stock = warehouse.get(row.warehouseId);
        const conflict = row.action !== 'keep' && (cell.version !== row.version || (row.action === 'warehouse' && (!stock || stock.version !== row.stockVersion)));
        return <Fragment key={row.slot}><tr className={conflict ? 'batch-conflict' : required ? 'batch-changed' : undefined}>
          <th><div className="batch-inline"><label className="check batch-part"><input aria-label={`勾选${name}`} type="checkbox" checked={row.selected} onChange={e => update(row.slot, selectRow(row, e.target.checked))}/>{name}</label>
            {cell.equipment && <small className="batch-current">{cell.label}</small>}</div></th>
          <td><select aria-label={`${name}批量操作`} value={row.action} onChange={e => {
            if (row.action !== 'keep' && !window.confirm('切换本行操作会重置本行输入，确定继续？')) return;
            changeAction(row, e.target.value as Action);
            if (e.target.value === 'clear') setExpanded(null);
          }}><option value="keep">保持原样</option><option value="edit" disabled={!cell.equipment}>纠正记录</option><option value="new">{cell.equipment ? '手动换装' : '手动录入'}</option><option value="warehouse" disabled={!working.daily!.warehouse.some(item => item.equipment.equipment_type === typeFor(row.slot))}>从仓库穿戴</option><option value="clear" disabled={!cell.equipment}>清除穿戴</option></select>
            {conflict && <p className="error">本行记录或库存版本已变化，草稿仍保留。{stock && <span>最新可用 {stock.quantity} 件。</span>}
              <button type="button" onClick={() => update(row.slot, { version: cell.version, stockVersion: stock?.version ?? row.stockVersion })}>保留输入并采用最新版本</button></p>}
          </td>
          <td>{row.action !== 'clear' && <div className="batch-inline batch-source">
            {row.action === 'warehouse' && <select aria-label={`${name}批量库存`} required={required} value={row.warehouseId} onChange={e => {
              const item = warehouse.get(e.target.value);
              update(row.slot, { warehouseId: e.target.value, stockVersion: item?.version ?? 0, fields: fieldsFor(item?.equipment ?? null), choices: draftChoices(item?.choices) });
            }}><option value="">请选择库存</option>{working.daily!.warehouse.filter(item => item.equipment.equipment_type === typeFor(row.slot)).map(item => <option key={item.id} value={item.id}>{item.label} · {item.quantity} 件{[item.choices.enchant, item.choices.rainbow].some(choice => choice.state !== 'unknown') ? ` · ${choiceSummary(item.choices, typeFor(row.slot) === 'weapon')}` : ''}</option>)}</select>}
            {manual && <>
              <input type="number" list="used-grades" min="1" max="2147483647" aria-label={name+'批量品级'} required={required} value={row.fields.grade} onChange={e=>{
                update(row.slot, { ...manualRow(row), selected: true, gradeOverride: true, fields: { ...row.fields, catalog_constitution:null, base_constitution_override:'', grade: e.target.value } });
              }}/>
            </>}
            <button className="quiet-button batch-more" type="button" aria-label={`${name}更多属性`} aria-expanded={expanded === row.slot} onClick={() => setExpanded(open => open === row.slot ? null : row.slot)}>更多</button>
          </div>}</td>
          <td>{manual && <div className="batch-inline"><Origin data={working} label={name+'原周期'} value={row.fields.cycle_origin_id} change={id=>update(row.slot,{...manualRow(row),selected:true,fields:{...row.fields,cycle_origin_id:id}})}/>
            {row.gradeOverride && uniform.grade && <button type="button" className="quiet-button" onClick={() => update(row.slot, { ...adoptGrade({ ...row, gradeOverride: false }, uniform.grade), selected: true })}>恢复统一</button>}</div>}</td>
          <td className="batch-check">{manual && (hasSocket(row) ? <input type="checkbox" aria-label={`${name}体质孔`} checked={row.fields.has_constitution_socket === 'true'} onChange={e => field(row, { has_constitution_socket: String(e.target.checked) })}/> : <small>不适用</small>)}</td>
          <td className="batch-check">{manual && <input type="checkbox" aria-label={`${name}绿字`} checked={row.fields.green_stats_ok === 'true'} onChange={e => field(row, { green_stats_ok: String(e.target.checked) })}/>}</td>
        </tr>{expanded === row.slot && row.action !== 'clear' && <tr className="batch-expanded"><td colSpan={6}>
          {manual && <div className="form-grid">
            <label>装备名称<input aria-label={`${name}批量装备名称`} maxLength={100} value={row.fields.name} onChange={e => field(row, { name: e.target.value })}/></label>
            <label>基础体质覆盖<input aria-label={`${name}批量体质覆盖`} type="number" min="0" max="2147483647" value={row.fields.base_constitution_override} onChange={e => field(row, { base_constitution_override: e.target.value })}/></label>
            <label>备注<input aria-label={`${name}批量备注`} maxLength={2000} value={row.fields.note} onChange={e => field(row, { note: e.target.value })}/></label>
          </div>}
          <ChoicesFields value={row.choices} onChange={choices => update(row.slot, { ...manualRow(row), selected: true, choices })} weapon={typeFor(row.slot) === 'weapon'} cycleId={row.fields.cycle_origin_id} equipmentType={typeFor(row.slot)}/>
        </td></tr>}</Fragment>;
      })}</tbody>
    </table></div></fieldset>
    <div className="dialog-actions"><small className="batch-count">已选 {chosen.length} · {hasChanges ? `待预览 ${chosen.filter(r => r.action !== 'keep').length} 行 · 拟扣库存 ${chosen.filter(r => r.action === 'warehouse' && r.warehouseId).length} 件` : '尚未修改'}</small><button type="button" disabled={pending} onClick={close}>取消</button><button className="primary" disabled={pending || !hasChanges}>预览整批更改</button></div>
  </form>;
}
