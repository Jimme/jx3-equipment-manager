"""Transactional, version-checked inverse of a single equipment event."""
import hashlib
import json

from fastapi import HTTPException
from sqlalchemy import select

from .domain import SLOTS, equipment_type
from .models import (AuditEvent, Character, EquipmentConfig, RaidDrop, RaidMemoState,
                     Template, WarehouseStack)
from .schemas import MutationInput
from .services import dump, replace_worn, require, writable_slot


class UndoInput(MutationInput):
    token: str


def drop_configs(value):
    if isinstance(value, list):
        for entry in value:
            yield from drop_configs(entry)
    elif isinstance(value, dict):
        if 'created_at' in value and 'config_id' in value:
            yield value['config_id']
        for child in value.values():
            yield from drop_configs(child)


def undo_metadata(session, account_id, op, before, after):
    data = {}
    if op == 'undo' and 'drop_version' in after:
        return {'source_undo': True}
    if op.startswith('drop'):
        data['drop_version'] = session.get(RaidMemoState, account_id).version
        data['drop_configs'] = sorted(set(drop_configs([before, after])))
    if op in ('warehouse_quantity', 'drop_quantity'):
        if (after or {}).get('quantity', 0) >= before['quantity']:
            return data
    elif op not in ('warehouse_equip', 'equipment_batch', 'drop_transfer', 'drops_batch_transfer',
                    'drop_clear', 'warehouse_clear'):
        return data
    if before:
        data['undoable'] = True
    return data


def check_removed_drops(session, event, data, memo):
    # Require an unbroken trail for intervening drop mutations, including earlier undos.
    first = data['drop_version']
    ensure(type(first) is int and 0 <= memo.version - first <= 50)
    if memo.version == first:
        return
    touched = set(data['drop_configs'])
    versions = set()
    records = session.scalars(select(AuditEvent.snapshots).where(
        AuditEvent.account_id == event.account_id, AuditEvent.created_at >= event.created_at,
        AuditEvent.id != event.id).order_by(AuditEvent.created_at.desc()).limit(50))
    for raw in records:
        entry = json.loads(raw)
        item = entry['after'] if entry.get('source_undo') else entry
        if 'drop_version' in item and item['drop_version'] > first:
            ensure(not touched.intersection(item['drop_configs']))
            versions.add(item['drop_version'])
    ensure(versions == set(range(first + 1, memo.version + 1)))


def pairs(op, b, a):
    if op == 'warehouse_quantity':
        yield 'stock', b, a
    elif op == 'drop_quantity':
        yield 'drop', b, a
    elif op == 'warehouse_clear':
        yield from (('stock', x, y) for x, y in zip(b['stacks'], a['stacks'], strict=True))
    elif op == 'drop_clear':
        yield from (('drop', x, None) for x in b)
    elif op in ('drops_batch_transfer', 'drop_transfer'):
        for x, y in (zip(b, a, strict=True) if isinstance(b, list) else [(b, a)]):
            yield 'stock', x['warehouse'], y['warehouse']
            yield 'drop', x['drop'], y.get('drop')
    elif op == 'warehouse_equip':
        yield 'stock', b['warehouse'], a['warehouse']
        yield 'worn', b['worn'], a['worn']
    elif op == 'equipment_batch':
        if len(a['stocks']) != len(a['deductions']):
            raise ValueError
        for kind, key in [('stock', 'stocks'), ('worn', 'worn')]:
            yield from ((kind, x, y) for x, y in zip(b[key], a[key], strict=True))
    elif op == 'replace_equipment':
        yield 'worn', b, a
    else:
        raise ValueError


def ensure(condition):
    if not condition:
        raise HTTPException(409, '记录已变化或快照不完整，无法安全撤销，未改动任何装备')


def undo_plan(session, account_id, event_id, token=None):
    try:
        return _plan(session, account_id, event_id, token)
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
        raise HTTPException(409, '历史快照不完整，不能撤销') from None


def _plan(session, account_id, event_id, token):
    event = require(session, AuditEvent, event_id)
    if event.account_id != account_id:
        raise HTTPException(404, '本账号没有该记录')
    data = json.loads(event.snapshots)
    ensure(data.get('undoable') is True and not data.get('undone'))
    changes, actions, seen = [], [], set()
    memo = None
    checked_removals = False

    def describe(cid, slot=None):
        if cid is None:
            return '空位'
        config = require(session, EquipmentConfig, cid)
        template = require(session, Template, config.template_id)
        ensure(not slot or template.equipment_type == equipment_type(slot))
        label = dict(SLOTS).get(template.equipment_type, '戒指') + (' · ' + template.name if template.name else '')
        parts = ['有孔' if template.has_constitution_socket else '无孔', '绿字达标' if template.green_stats_ok else '绿字未达标']
        for kind, name in [('enchant', '附魔'), ('rainbow', '五彩石')]:
            state = getattr(config, kind + '_state')
            if state == 'configured':
                value = getattr(config, kind + '_constitution')
                parts.append(name + ' ' + getattr(config, kind + '_name') + (f' 体质 {value}' if value is not None else ''))
            elif state != 'not_applicable':
                parts.append(name + ('无' if state == 'none' else '未录入'))
        if template.base_constitution_override is not None:
            parts.append(f'体质覆盖 {template.base_constitution_override}')
        if template.note:
            parts.append(template.note)
        return f"{label} {template.actual_grade}品（{'，'.join(parts)}）"

    for kind, old, current in pairs(event.operation, data['before'], data['after']):
        if kind == 'worn':
            char, slot = old['character_id'], old['slot']
            key = (kind, char, slot)
            row = writable_slot(session, account_id, char, slot)
            ensure(dump(row) == current and row.version == old['version'] + 1)
            who = require(session, Character, char).name
            changes.append(f"{who} · {dict(SLOTS)[slot]}：{describe(row.config_id, slot)} → {describe(old['config_id'], slot)}")
        else:
            ensure(old['account_id'] == account_id)
            key = (kind, old['id'])
            model = RaidDrop if kind == 'drop' else WarehouseStack
            row = session.get(model, old['id'])
            qty = old['quantity']
            ensure(type(qty) is int and (kind == 'stock' or qty > 0) and 0 <= qty <= 2147483647)
            if kind == 'drop':
                memo = require(session, RaidMemoState, account_id)
            if current is None:
                # A removed drop has no row version to check. Guard against delete/recreate cycles.
                ensure(kind == 'drop' and not row and old['config_id'] in data['drop_configs'])
                if not checked_removals:
                    check_removed_drops(session, event, data, memo)
                    checked_removals = True
                ensure(not session.scalar(select(RaidDrop.id).where(
                    RaidDrop.account_id == account_id, RaidDrop.config_id == old['config_id'])))
            else:
                ensure(row and dump(row) == current and row.config_id == old['config_id']
                       and row.version == old['version'] + 1)
            changes.append(f"{'仓库' if kind == 'stock' else '掉落'} · {describe(old['config_id'])}：{row.quantity if row else 0} → {qty} 件")
        ensure(key not in seen)
        seen.add(key)
        actions.append((kind, row, old))

    ensure(actions)
    if memo:
        ensure(set(data['drop_configs']) == {old['config_id'] for kind, _, old in actions if kind == 'drop'})
    digest = hashlib.sha256(json.dumps([account_id, event.id, event.snapshots, changes]).encode()).hexdigest()
    if token is not None:
        ensure(token == digest)
        for kind, row, old in actions:
            if kind == 'worn':
                replace_worn(session, row, old['config_id'], row.version)
            elif row is None:
                session.add(RaidDrop(id=old['id'], account_id=account_id, config_id=old['config_id'],
                                     quantity=old['quantity'], created_at=old['created_at'], version=old['version'] + 2))
            else:
                row.quantity = old['quantity']
                row.version += 1
        if memo:
            memo.version += 1
        event.snapshots = json.dumps({**data, 'undone': True}, ensure_ascii=False)
    result = {'changes': changes, 'token': digest}
    if memo and token is not None:
        result.update(drop_version=memo.version, drop_configs=data['drop_configs'])
    return result
