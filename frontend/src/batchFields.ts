import { optionalInteger } from './api';
import type { ChoicesDraft } from './ChoicesFields';
import type { EquipmentInput, Template } from './types';

export function fieldsFor(equipment: Template | null) {
  return { grade: String(equipment?.actual_grade ?? ''), cycle_origin_id: equipment?.cycle_origin_id ?? '', catalog_constitution: equipment?.catalog_constitution ?? null, has_constitution_socket: String(equipment?.has_constitution_socket ?? false),
    green_stats_ok: String(equipment?.green_stats_ok ?? false), name: equipment?.name ?? '', note: equipment?.note ?? '',
    base_constitution_override: equipment?.base_constitution_override?.toString() ?? '' };
}

export type Fields = ReturnType<typeof fieldsFor>;

// A collapsed detail row has no mounted controls. Validate its draft as well.
export function invalidDetail(fields: Fields | null, choices: ChoicesDraft, weapon: boolean) {
  const invalid = (value: string) => value.trim() !== '' &&
    (!Number.isSafeInteger(Number(value)) || Number(value) < 0 || Number(value) > 2147483647);
  if (fields && invalid(fields.base_constitution_override)) return '基础体质覆盖应为非负整数';
  for (const key of ['enchant', 'rainbow'] as const) {
    const choice = choices[key];
    if (choice.state !== 'configured' || (key === 'rainbow' && !weapon)) continue;
    const label = key === 'enchant' ? '附魔' : '五彩石';
    if (!choice.name.trim() && !choice.constitution.trim()) return label + '需填写名称或体质';
    if (invalid(choice.constitution)) return label + '体质应为非负整数';
  }
  return '';
}

export function focusBatchDetail() {
  requestAnimationFrame(() => {
    const input = document.querySelector<HTMLInputElement>('dialog[open] .batch-expanded input:invalid, dialog[open] .batch-expanded input[required]');
    input?.focus();
    input?.reportValidity();
  });
}

export function socketApplicable(type: string) {
  return type !== 'ring';
}

export function equipmentInput({grade, ...fields}: Fields, type: string): EquipmentInput {
  return { ...fields, actual_grade: Number(grade), equipment_type: type, base_constitution_override: optionalInteger(fields.base_constitution_override),
    has_constitution_socket: !socketApplicable(type) ? false : fields.has_constitution_socket==='' ? null : fields.has_constitution_socket === 'true',
    green_stats_ok: fields.green_stats_ok==='' ? null : fields.green_stats_ok === 'true' };
}
