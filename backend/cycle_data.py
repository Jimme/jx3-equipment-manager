"""Cycle configuration with preview, version checks and consistent backups."""
import csv
import io
import json
from .previews import prune_previews
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import ValidationError
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .database import backup_database
from .domain import SLOTS
from .models import (Account, Character, Cycle, CycleBaseStat, CycleBuffThreshold, CycleChangePreview,
                     CycleEnchantStat, CycleRainbowStat, CycleRefineStat, CycleStoneStat,
                     EquipmentConfig, RaidDrop, Template, WarehouseStack, Workspace)
from .schemas import (BaseStatInput, BuffThresholdInput, CycleArchiveInput, CycleCopyInput,
                      CycleCsvPreviewInput, CycleTablePreviewInput, EnchantStatInput,
                      RainbowStatInput, RefineStatInput, StoneStatInput)
from .services import audit, dump, new_id, require

SPECS = {
    'base': (CycleBaseStat, BaseStatInput, ('actual_grade', 'equipment_type'), ('actual_grade', 'equipment_type', 'constitution')),
    'refine': (CycleRefineStat, RefineStatInput, ('actual_grade', 'equipment_type', 'refine_level'), ('actual_grade', 'equipment_type', 'refine_level', 'constitution')),
    'stone': (CycleStoneStat, StoneStatInput, ('stone_level',), ('stone_level', 'constitution')),
    'enchant': (CycleEnchantStat, EnchantStatInput, ('equipment_type', 'name'), ('equipment_type', 'name', 'constitution')),
    'rainbow': (CycleRainbowStat, RainbowStatInput, ('name',), ('name', 'constitution')),
    'buff': (CycleBuffThreshold, BuffThresholdInput, ('skill', 'stacks'), ('skill', 'stacks', 'threshold')),
}
HEADERS = {'actual_grade': '真实品级', 'equipment_type': '部位', 'constitution': '体质', 'refine_level': '精炼等级', 'stone_level': '五行石等级', 'name': '名称', 'skill': '技能名称', 'stacks': '层数', 'threshold': '体质阈值'}
TYPE_NAMES = {**{key: name for key, name in SLOTS if not key.startswith('ring')}, 'ring': '戒指'}
TYPE_KEYS = {name: key for key, name in TYPE_NAMES.items()}


def spec_for(kind):
    if kind not in SPECS:
        raise HTTPException(404, '数值表不存在')
    return SPECS[kind]


def rows_for(session, cycle_id, kind):
    model, _, keys, columns = spec_for(kind)
    return [{key: getattr(row, key) for key in columns} for row in session.scalars(select(model).where(model.cycle_id == cycle_id).order_by(*(getattr(model, key) for key in keys)))]


def validate_rows(kind, rows, line_numbers=None):
    _, schema, keys, _ = spec_for(kind)
    if len(rows) > 5000:
        raise HTTPException(422, '单次数值表最多 5000 行')
    result, seen, errors = [], set(), []
    for index, raw in enumerate(rows):
        line = line_numbers[index] if line_numbers else index + 1
        try:
            row = schema.model_validate(raw).model_dump()
            key = tuple(row[field] for field in keys)
            if key in seen:
                errors.append(f'第{line}行：相同查询维度重复，请合并后导入')
            seen.add(key)
            result.append(row)
        except ValidationError as error:
            for item in error.errors():
                field = str(item['loc'][0]) if item['loc'] else ''
                messages = {'int_type': '请输入整数', 'missing': '必填项未填写', 'literal_error': '部位无效，请使用本表提供的部位名称', 'string_too_short': '请填写名称', 'string_too_long': '名称最多 100 个字符', 'extra_forbidden': '出现多余字段，请检查表头', 'greater_than': '必须大于 0', 'greater_than_equal': '不能小于 0', 'less_than_equal': '数值超出允许范围'}
                message = messages.get(item['type'], item['msg'].removeprefix('Value error, '))
                errors.append(f"第{line}行【{HEADERS.get(field, field)}】：{message}")
    if not errors and kind == 'buff':
        for skill in {r['skill'] for r in result}:
            known = sorted((r for r in result if r['skill'] == skill and r['threshold'] is not None), key=lambda r: r['stacks'])
            for lower, higher in zip(known, known[1:]):
                if lower['threshold'] > higher['threshold']:
                    index = result.index(higher)
                    line = line_numbers[index] if line_numbers else index + 1
                    errors.append(f'第{line}行【体质阈值】：技能“{skill}”高层阈值不能低于低层；未知项可以留空')
    if errors:
        raise HTTPException(422, '\n'.join(errors[:30]))
    return sorted(result, key=lambda row: tuple(row[key] for key in keys))


def scope_hash(references):
    import hashlib
    return hashlib.sha256(json.dumps(sorted(references)).encode()).hexdigest()


def socket_scope(session, cycle_id, types):
    refs = []
    from .models import Loadout
    from .domain import equipment_type
    result = {'worn': 0}
    for record in session.scalars(select(Loadout)):
        for slot, row in json.loads(record.current).items():
            if row['fix'].get('origin',row['origin'])==cycle_id and equipment_type(slot) in types:
                refs.append(('worn', (record.character_id, slot, record.version)))
                result['worn'] += 1
    for name, model in [('warehouse', WarehouseStack), ('drops', RaidDrop)]:
        result[name] = 0
        for item in session.scalars(select(model)
                .join(EquipmentConfig, model.config_id == EquipmentConfig.id)
                .join(Template, EquipmentConfig.template_id == Template.id)
                .where(Template.cycle_origin_id == cycle_id, Template.equipment_type.in_(types))):
            count = 1 if name == 'worn' else item.quantity
            if count:
                refs.append((name, json.dumps(dump(item), sort_keys=True)))
                result[name] += count
    return {**result, 'scope': scope_hash(refs)}


def make_cycle_data_router(engine, read_database):
    router = APIRouter(prefix='/api/cycles')

    def write_database():
        with Session(engine.execution_options(sqlite_immediate=True)) as session:
            yield session

    READ, WRITE = Depends(read_database), Depends(write_database)

    @router.get('/{cycle_id}/socket-impact')
    def socket_impact(cycle_id: str, types: str | None = None, session: Session = READ):
        cycle = require(session, Cycle, cycle_id)
        keys = set(TYPE_NAMES) if types is None else set(types.split(','))
        return {'version': cycle.version, **socket_scope(session, cycle_id, keys - {'ring'})}

    def editable(session, cycle_id):
        cycle = require(session, Cycle, cycle_id)
        if cycle.archived:
            raise HTTPException(409, '历史周期已归档，只能查看或复制；需要编辑请先恢复')
        return cycle

    def check_version(cycle, expected):
        if cycle.version != expected:
            raise HTTPException(409, '周期配置已变化，请重新读取并生成预览')

    @router.put('/{cycle_id}/archive')
    def archive_cycle(cycle_id: str, payload: CycleArchiveInput, session: Session = WRITE):
        cycle = require(session, Cycle, cycle_id)
        check_version(cycle, payload.expected_version)
        if payload.archived and session.get(Workspace, 1).active_cycle_id == cycle_id:
            raise HTTPException(409, '请先切换到另一个当前周期，再归档旧周期')
        before = dump(cycle)
        cycle.archived = payload.archived
        cycle.version += 1
        audit(session, 'archive_cycle', cycle_id, before, dump(cycle))
        session.commit()
        return dump(cycle)

    @router.delete('/{cycle_id}')
    def delete_empty_cycle(cycle_id: str, expected_version: int = Query(ge=0), session: Session = WRITE):
        cycle = require(session, Cycle, cycle_id)
        check_version(cycle, expected_version)
        workspace = session.get(Workspace, 1)
        if workspace.active_cycle_id == cycle_id:
            workspace.active_cycle_id = session.scalar(select(Cycle.id).where(
                Cycle.id != cycle_id, Cycle.archived.is_(False),
            ).order_by(Cycle.name, Cycle.id).limit(1))
            session.flush()
        from .models import Loadout, BuffRule
        if cycle.grade_rules != "[]" or session.get(BuffRule,cycle_id) or any(cycle_id in (row.current+row.previous) for row in session.scalars(select(Loadout))):
            raise HTTPException(409,'周期仍有关联资料，请归档')
        # Previews are temporary. Foreign keys protect sources, data and history links.
        session.execute(delete(CycleChangePreview).where(CycleChangePreview.cycle_id == cycle_id))
        audit(session, 'delete_cycle', cycle_id, dump(cycle), None)
        session.delete(cycle)
        try:
            session.commit()
        except IntegrityError:
            session.rollback()
            raise HTTPException(409, '此周期已有来源、装备、数值或其他记录引用，只能归档') from None
        return {'active_cycle_id': workspace.active_cycle_id}

    return router
