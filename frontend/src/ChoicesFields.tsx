import { optionalInteger } from './api';
import type { AttachmentChoice, EquipmentChoices } from './types';

type ChoiceDraft = { state: AttachmentChoice['state']; name: string; constitution: string };
export type ChoicesDraft = { enchant: ChoiceDraft; rainbow: ChoiceDraft };

export function draftChoices(choices?: EquipmentChoices | null): ChoicesDraft {
  const draft = (value?: AttachmentChoice) => ({ state: value?.state ?? 'unknown' as const, name: value?.name ?? '', constitution: value?.constitution?.toString() ?? '' });
  return { enchant: draft(choices?.enchant), rainbow: draft(choices?.rainbow) };
}

export function serializeChoices(choices: ChoicesDraft): EquipmentChoices {
  const convert = (value: ChoiceDraft): AttachmentChoice => value.state === 'configured'
    ? { state: value.state, name: value.name, constitution: optionalInteger(value.constitution) }
    : { state: value.state, name: '', constitution: null };
  return { enchant: convert(choices.enchant), rainbow: convert(choices.rainbow) };
}

export function choiceSummary(choices: EquipmentChoices, weapon: boolean): string {
  const text = (choice: AttachmentChoice) => choice.state === 'unknown' ? '未录入' : choice.state === 'none' ? '确认无' : `${choice.name || '手填数值'}${choice.constitution === null ? '（体质未知）' : `（体质 ${choice.constitution}）`}`;
  return `附魔：${text(choices.enchant)}${weapon ? `；五彩石：${text(choices.rainbow)}` : ''}`.split('；').filter(x=>!x.endsWith('：未录入')).join('；');
}

export function draftChoiceSummary(choices: ChoicesDraft, weapon: boolean): string {
  const text = (choice: ChoiceDraft) => choice.state === 'unknown' ? '未录入' : choice.state === 'none' ? '确认无'
    : `${choice.name.trim() || '手填数值'}${choice.constitution.trim() ? `（体质 ${choice.constitution}）` : '（体质未知）'}`;
  return `附魔：${text(choices.enchant)}${weapon ? `；五彩石：${text(choices.rainbow)}` : ''}`;
}

export function ChoicesFields({value,onChange,weapon}:{value:ChoicesDraft;onChange:(value:ChoicesDraft)=>void;weapon:boolean}) {
  function choice(prefix: 'enchant' | 'rainbow', title: string) {
    const fields = value[prefix];
    const change = (update: Partial<ChoiceDraft>) => onChange({ ...value, [prefix]: { ...fields, ...update } });
    return <div className="attachment-choice"><label>{title}<select aria-label={title} value={fields.state} onChange={e => change({ state: e.target.value as ChoiceDraft['state'] })}>
      <option value="unknown">未录入</option><option value="none">确认没有</option><option value="configured">记录名称或数值</option>
    </select></label>{fields.state === 'configured' && <div className="form-grid">
      <label>{title}名称<input aria-label={`${title}名称`} maxLength={100} required={!fields.constitution.trim()} placeholder="类型、档位或你认识的名称" value={fields.name} onChange={e => change({ name: e.target.value })}/></label>
      <label>{title}体质贡献（可空）<input aria-label={`${title}体质贡献`} type="number" min="0" max="2147483647" required={!fields.name.trim()} value={fields.constitution} onChange={e => change({ constitution: e.target.value })}/></label>
    </div>}</div>;
  }
  return <>{choice('enchant', '附魔')}{weapon && choice('rainbow', '五彩石')}<p className="hint">仅记在本件备忘中，不改变角色。只填名称时体质未知，明确不加体质可填 0。</p></>;
}
