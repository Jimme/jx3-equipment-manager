import { useEffect, useRef, useState } from 'react';
import { guardQuantities } from './InventoryQuantity';
import { api } from './api';
import { ChoicesFields, draftChoiceSummary, draftChoices, serializeChoices } from './ChoicesFields';
import { compareEquipment } from './equipmentUtils';
import type { Data, DailyData, InventoryItem, Matrix, Run } from './types';

type Props = { data: Data; item: InventoryItem; requestId: string; run: Run; pending: boolean; close: () => void; savedClose?: () => void; onDirty?: (dirty: boolean) => void; initialCharacter?: string; initialSlot?: string; fixedTarget?: boolean; targetInTitle?: boolean };

export function WarehouseEquip({ data, item, requestId, initialCharacter, initialSlot, fixedTarget = false, targetInTitle = false, run, pending, close, savedClose, onDirty }: Props) {
  const characters = data.matrix!.characters;
  const [characterId, setCharacterId] = useState(initialCharacter ?? (characters.length === 1 ? characters[0].id : ''));
  const ring=item.equipment.equipment_type==='ring';
  const cells=data.matrix!.cells[characterId];
  const [slot,setSlot]=useState<string>(()=>initialSlot??(!ring?item.equipment.equipment_type:
    !cells?.ring1.equipment?'ring1':!cells.ring2.equipment?'ring2':''));
  const [choices, setChoices] = useState(() => draftChoices(item.choices));
  const [baseline, setBaseline] = useState({ item, matrix: data.matrix! });
  const [latest, setLatest] = useState<typeof baseline | null>(null);
  const initial = useRef(JSON.stringify(choices));
  const dirty = JSON.stringify(choices) !== initial.current;
  useEffect(() => { onDirty?.(dirty); return () => onDirty?.(false); }, [dirty, onDirty]);
  const cell = baseline.matrix.cells[characterId]?.[slot];
  const character = baseline.matrix.characters.find(c => c.id === characterId);
  const slotName = data.workspace.slots.find(s => s.key === slot)?.name;
  const downgrade = cell?.equipment && compareEquipment(baseline.item.equipment, cell.equipment, data.matrix!.account.comparison_mode) < 0;
  return <form onSubmit={e => { e.preventDefault(); if (!cell) return; void guardQuantities(run,'warehouse',[baseline.item])(() => api(`/accounts/${item.account_id}/warehouse/${item.id}/equip`, 'POST', {
    request_id: requestId, expected_version: baseline.item.version, expected_equipment_version: cell.version, character_id: characterId, slot, choices: serializeChoices(choices),
  }), '已穿戴', savedClose ?? close); }}><fieldset disabled={pending}>
    <button type="button" className="verify-stock" hidden={!cell} disabled={!cell} onClick={() => void run(async () => {
      const [matrix, daily] = await Promise.all([api<Matrix>(`/accounts/${item.account_id}/matrix`), api<DailyData>(`/accounts/${item.account_id}/daily?include_gaps=false`)]);
      const stock = daily.warehouse.find(row => row.id === item.id);
      if (!stock || !matrix.cells[characterId]?.[slot]) throw new Error('库存耗尽或角色已移除，输入保留，请核对后退出');
      setLatest({ item: stock, matrix });
    }, '', undefined, false)}>读取最新记录核对</button>
    {latest && <p className="replacement-note">最新库存 {latest.item.quantity} 件；当前穿戴 {latest.matrix.cells[characterId]?.[slot]?.label}。附加配置输入仍保留。
      <button type="button" onClick={() => { setBaseline(latest); setLatest(null); }}>保留输入并采用最新版本</button></p>}
    <p className="item-heading">{baseline.item.label} {baseline.item.equipment.name} <small>可用 {baseline.item.quantity} 件</small></p>
    {!targetInTitle && (fixedTarget ? <p className="fixed-field">角色 · {character?.name} · {slotName}</p> :
      <div className="equip-choices" aria-label="穿戴对象">
        {baseline.matrix.characters.map(c=>{
          const slots=ring?['ring1','ring2']:[item.equipment.equipment_type];
          return <div key={c.id}><b>{c.name}</b>{slots.map(key=>{
            const current=baseline.matrix.cells[c.id][key];
            const diff=current.equipment?compareEquipment(item.equipment,current.equipment,baseline.matrix.account.comparison_mode):1;
            return <button key={key} type="button" aria-pressed={characterId===c.id&&slot===key}
              aria-label={c.name+' 穿戴到'+data.workspace.slots.find(s=>s.key===key)?.name}
              onClick={()=>{setCharacterId(c.id);setSlot(key);setLatest(null);}}>
              {ring&&<small>{key==='ring1'?'戒1':'戒2'} </small>}{current.equipment?current.label:'空位'}
              <strong className={diff<0?'lower':''}>{diff>0?' ↑ ':diff<0?' ↓ ':' → '}{item.label}</strong>
            </button>;
          })}</div>;
        })}
      </div>)}
    {cell && <p className={downgrade ? 'replacement-note downgrade-note' : 'replacement-note'}>
      {character?.name} · {slotName}：{cell.label} → {item.label}。
      {downgrade && <strong> 新装备比当前装备差。</strong>}确认后库存扣 1 件，旧装备不回库。
    </p>}
    <details className="optional-fields menu-disclosure"><summary>附魔{item.equipment.equipment_type === 'weapon' && '与五彩石'}</summary><ChoicesFields value={choices} onChange={setChoices} weapon={item.equipment.equipment_type === 'weapon'} cycleId={item.equipment.cycle_origin_id} equipmentType={item.equipment.equipment_type}/><p className="hint">修改只影响取出的 1 件。</p></details>
    <p className="hint" aria-live="polite" data-testid="equip-choice-summary">{draftChoiceSummary(choices, item.equipment.equipment_type === 'weapon')}</p>
    <div className="dialog-actions"><button type="button" onClick={close}>取消</button><button className="primary" disabled={!cell}>{downgrade ? '确认换成较低配置' : '确认穿戴'}</button></div>
  </fieldset></form>;
}
