import { optionalInteger } from './api';
import type { ChoicesDraft } from './ChoicesFields';
import type { Data, EquipmentInput, Source, Template } from './types';

export function fieldsFor(equipment: Template | null) {
  return { source_id: equipment?.source_id ?? '', has_constitution_socket: String(equipment?.has_constitution_socket ?? false),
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

export function rowSourcesFor(active: Source[], existing?: Source) {
  return existing && !existing.active ? [...active, existing] : active;
}

export function availableSources(data: Data, existingId = '') {
  const active = data.sources.filter(source => source.active || source.id === existingId);
  return active.sort((a, b) => Number(b.cycle_id === data.cycleId) - Number(a.cycle_id === data.cycleId));
}

export function sourceLabel(data: Data, source: Source) {
  const cycle = data.workspace.cycles.find(item => item.id === source.cycle_id);
  return `${source.name} · ${source.actual_grade} · ${cycle?.name ?? ''}${source.active ? '' : '（已停用）'}`;
}

export function socketApplicable(type: string) {
  return type !== 'ring';
}

export function equipmentInput(fields: Fields, type: string, expectedGrade?: number): EquipmentInput {
  return { ...fields, expected_source_grade: expectedGrade, equipment_type: type, base_constitution_override: optionalInteger(fields.base_constitution_override),
    has_constitution_socket: socketApplicable(type) && fields.has_constitution_socket === 'true',
    green_stats_ok: fields.green_stats_ok === 'true' };
}
