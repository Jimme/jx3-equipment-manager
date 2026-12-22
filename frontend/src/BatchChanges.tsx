import { choiceSummary } from './ChoicesFields';
import type { Data, Template } from './types';

export type Preview = { preview_id?: string; unchanged: boolean; changes: { slot: string; name: string; action: string; before: string; after: string; before_equipment?: Template; after_equipment?: Template; before_choices?: Parameters<typeof choiceSummary>[0]; after_choices?: Parameters<typeof choiceSummary>[0]; warehouse_id: string | null }[]; deductions: Record<string, number> };

export function baseSummary(item: Template & {cycle_default?: number|null}) {
  const table = item.cycle_default;
  const catalog = item.catalog_constitution;
  if (item.base_constitution_override != null) return '手动覆盖 ' + item.base_constitution_override;
  if (catalog == null) return '按周期默认（缺失为未知）';
  return '装备基础 ' + catalog + (table != null && table !== catalog ? '（周期表为 ' + table + '）' : '');
}

export function BatchChanges({preview, working}: {preview:Preview; working:Data}) {
  const typeFor = (slot:string) => slot.startsWith('ring') ? 'ring' : slot;
  return <>
    {preview.unchanged ? <p>内容与当前记录相同，无需保存。</p> : <div className="config-scroll"><table className="daily-table">
      <thead><tr><th>部位</th><th>操作</th><th>当前</th><th>更改为</th></tr></thead>
      <tbody>{preview.changes.map(change => <tr key={change.slot}><th>{change.name}</th>
        <td>{({ edit: '纠错', new: change.before_equipment?'换新':'新增', warehouse: '库存穿戴', clear: '清除' } as Record<string, string>)[change.action]}{change.warehouse_id && ' · 库存扣 1 件'}</td>
        <td>{change.before}{change.before_equipment && <small>{working.workspace.cycles.find(c => c.id === change.before_equipment!.cycle_origin_id)?.name} {change.before_equipment.note}</small>}
          {change.before_equipment && <small>名称：{change.before_equipment.name || '未填写'}；基础体质：{baseSummary(change.before_equipment)}</small>}
          {change.before_choices && <small>{choiceSummary(change.before_choices, typeFor(change.slot) === 'weapon')}</small>}</td>
        <td>{change.after}{change.after_equipment && <small>{working.workspace.cycles.find(c => c.id === change.after_equipment!.cycle_origin_id)?.name} {change.after_equipment.note}</small>}
          {change.after_equipment && <small>名称：{change.after_equipment.name || '未填写'}；基础体质：{baseSummary(change.after_equipment)}</small>}
          {change.after_choices && <small>{choiceSummary(change.after_choices, typeFor(change.slot) === 'weapon')}</small>}</td>
      </tr>)}</tbody></table></div>}
  </>;
}
