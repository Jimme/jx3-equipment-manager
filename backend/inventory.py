"""Account-local inventory transactions and read-only upgrade candidates."""
import hashlib
import json
import sqlite3
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from .database import backup_database
from .domain import socket_required, SLOTS, compare, equipment_type, label
from .undo import undo_metadata, undo_plan, UndoInput
from .models import AuditEvent, Character, Cycle, CycleBaseStat, EquipmentConfig, MutationReceipt, RaidDrop, RaidMemoState, Template, WarehouseStack
from .schemas import DropBatchTransfer, DropClear, DropTransfer, EquipmentChoices, InventoryAdd, InventoryEdit, QuantityChange, WarehouseClear, WarehouseEquip
from .services import (BASE_STAT_MATCH, active_account, choices_for, create_config, create_template, dump,
                       new_id, require, template_snapshot, template_view)


def describe_item(session, row):
    config = require(session, EquipmentConfig, row.config_id)
    template = require(session, Template, config.template_id)
    return item_view(row, config, template_view(session, template))


def item_view(row, config, equipment):
    return {**dump(row), 'equipment': equipment, 'choices': choices_for(config),
            'label': label(equipment['short_label'], equipment['has_constitution_socket'], equipment['green_stats_ok'], equipment['socket_applicable'])}


def inventory_rows(model):
    return (select(model, EquipmentConfig, Template, CycleBaseStat.constitution, Cycle.socket_exempt_types).select_from(model)
            .join(EquipmentConfig, EquipmentConfig.id == model.config_id)
            .join(Template, Template.id == EquipmentConfig.template_id)
            .join(Cycle, Cycle.id == Template.cycle_origin_id)
            .outerjoin(CycleBaseStat, BASE_STAT_MATCH))


def owned(session, cls, account_id, item_id):
    item = require(session, cls, item_id)
    if item.account_id != account_id:
        raise HTTPException(404, '此账号下没有该记录')
    return item


def check_version(actual, expected):
    if actual != expected:
        raise HTTPException(409, '记录已变化，请刷新后重试，避免覆盖其他页面的操作')


def memo_state(session, account_id):
    state = session.get(RaidMemoState, account_id)
    if state is None:
        state = RaidMemoState(account_id=account_id, version=0)
        session.add(state)
        session.flush()
    return state


def check_transfer_targets(session, account_id, pairs):
    # Empty stacks are retained internally for undo but absent from the user's snapshot.
    targets = {row.config_id: row for row in session.scalars(select(WarehouseStack).where(
        WarehouseStack.account_id == account_id, WarehouseStack.quantity > 0,
        WarehouseStack.config_id.in_([note.config_id for note, _ in pairs])))}
    for note, expected in pairs:
        stock = targets.get(note.config_id)
        actual = dict(id=stock.id, version=stock.version, quantity=stock.quantity) if stock else None
        if actual != (expected.model_dump() if expected else None):
            raise HTTPException(409, '目标库存已变化，本次未转入。请核对最新数量后再确认。')


def add_stock(session, account_id, config_id, quantity):
    stack = session.scalar(select(WarehouseStack).where(WarehouseStack.account_id == account_id, WarehouseStack.config_id == config_id))
    if stack is None:
        stack = WarehouseStack(id=new_id(), account_id=account_id, config_id=config_id, quantity=0, version=0)
        session.add(stack)
        session.flush()
    before = dump(stack)
    if stack.quantity + quantity > 2147483647:
        raise HTTPException(422, '库存数量超出可记录范围')
    stack.quantity += quantity
    stack.version += 1
    session.flush()
    return stack, before


def add_drop(session, account_id, config_id, quantity):
    note = session.scalar(select(RaidDrop).where(RaidDrop.account_id == account_id, RaidDrop.config_id == config_id))
    if note is None:
        note = RaidDrop(id=new_id(), account_id=account_id, config_id=config_id, quantity=quantity,
                        version=0, created_at=datetime.now(timezone.utc).isoformat())
        session.add(note)
    else:
        if note.quantity + quantity > 2147483647:
            raise HTTPException(422, '掉落合计数量超出可记录范围')
        note.quantity += quantity
        note.version += 1
    session.flush()
    return note


def start_operation(session, account_id, operation, payload):
    active_account(session, account_id)
    fingerprint = hashlib.sha256(json.dumps([operation, payload.model_dump()], sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
    receipt = session.get(MutationReceipt, (account_id, payload.request_id))
    if receipt:
        if receipt.fingerprint != fingerprint:
            raise HTTPException(409, '这次操作的编号已被使用，请刷新后重新操作')
        result = json.loads(receipt.result)
        if result.get('_restored_request'):
            raise HTTPException(409, '工作空间已恢复，此旧请求不能再次执行，请刷新后重新操作')
        return fingerprint, result
    return fingerprint, None


def finish_operation(session, account_id, operation, entity_id, payload, fingerprint, before, after, summary, result):
    event_id = new_id()
    if operation in ('drop_transfer', 'drops_batch_transfer'):
        result = {**result, 'event_id': event_id}
    session.add(AuditEvent(id=event_id, created_at=datetime.now(timezone.utc).isoformat(), account_id=account_id,
                           operation=operation, entity_id=entity_id,
                           snapshots=json.dumps({'before': before, 'after': after, 'summary': summary, **undo_metadata(session, account_id, operation, before, after)}, ensure_ascii=False)))
    session.add(MutationReceipt(account_id=account_id, request_id=payload.request_id, fingerprint=fingerprint,
                                result=json.dumps(result, ensure_ascii=False)))
    session.commit()
    return result


def pendant_upgrade(worn, item):
    """Default comparison. Only definite gains belong in matrix recommendations."""
    candidate = item['equipment']
    facts = json.loads(candidate.get('pendant') or '{}')
    old = worn.get('worn') or {}
    if old.get('quality') == facts.get('quality') == 'normal':
        return None
    if not old.get('quality') or not facts.get('quality'):
        return False
    base = candidate['base_constitution_override']
    if base is None:
        base = candidate['catalog_constitution']
    if base is None or old['base'] is None or old['gain'] is None or old['level']>8:
        return False
    level = old['level']
    if level and 'limit' not in facts and facts.get('level') != level:
        return False
    n = min(level, facts.get('limit', level))
    gain = facts['gain'] if facts.get('level') == n else (base*n*(7+3*n)+1000)//2000
    effects = old['effects']
    count = facts.get('holes', 1) if candidate['has_constitution_socket'] else 0
    if candidate['has_constitution_socket'] is None or old['stone'] is None:
        return False
    if count and (not effects or None in effects or (len(effects)!=count and len(set(effects))!=1)):
        return False
    stone = sum(effects[:count]) + max(0,count-len(effects))*(effects[0] if count else 0)
    delta = base+gain+stone-old['base']-old['gain']-old['stone']
    if old.get('special') or facts.get('special'):
        ench = item['choices']['enchant']
        value = 0 if ench['state']=='none' else ench['constitution']
        if value is None or old['enchant'] is None:
            return False
        delta += value-old['enchant']
    def flags(e):
        return [e['green_stats_ok'], e['has_constitution_socket'] if e['socket_applicable'] else True]
    pairs = list(zip(flags(worn),flags(candidate)))
    if any(a is None or b is None for a,b in pairs):
        return False
    return delta>=0 and all(a is False or b is True for a,b in pairs) and (
        delta>0 or any(a is False and b is True for a,b in pairs))


def read_daily(session, account_id, skip_unconfigured_gaps=False, include_gaps=True, gaps_only=False):
    account = active_account(session, account_id)
    warehouse = [item_view(row, config, template_snapshot(template, base, available)) for row, config, template, base, available in session.execute(
        inventory_rows(WarehouseStack).where(WarehouseStack.account_id == account_id, WarehouseStack.quantity > 0).order_by(WarehouseStack.id))]
    drops = [] if gaps_only else [item_view(row, config, template_snapshot(template, base, available)) for row, config, template, base, available in session.execute(
        inventory_rows(RaidDrop).where(RaidDrop.account_id == account_id).order_by(RaidDrop.created_at, RaidDrop.id))]
    state = None if gaps_only else session.get(RaidMemoState, account_id)
    gaps = []
    result = {'warehouse': warehouse, 'drops': drops, 'drop_version': state.version if state else 0, 'gaps': gaps}
    if gaps_only:
        result = {'warehouse': [], 'gaps': gaps}
    if not include_gaps or (skip_unconfigured_gaps and account.target_grade is None):
        return result
    characters = list(session.scalars(select(Character).where(Character.account_id == account_id, Character.archived.is_(False)).order_by(Character.sort_order, Character.name, Character.id)))
    from .loadouts import matrix
    reports = matrix(session, account, characters)

    def conditions(e):
        return (True if not e['socket_applicable'] else e['has_constitution_socket'], e['green_stats_ok'])

    def improves(current, candidate):
        grade = candidate['actual_grade']
        if grade != current['actual_grade']:
            return grade > current['actual_grade']
        if grade != account.target_grade or account.comparison_mode == 'grade':
            return False
        before, after = conditions(current), conditions(candidate)
        return (all(x is True or y is False for y, x in zip(before, after))
                and any(y is False and x is True for y, x in zip(before, after)))

    candidates_by_type = defaultdict(list)
    for item in warehouse:
        equipment = item['equipment']
        if item['quantity'] > 0:
            candidates_by_type[equipment['equipment_type']].append((item['id'], equipment))

    by_id = {item['id']:item for item in warehouse}
    names = set()
    for character in characters:
        display = character.name
        suffix = 2
        while display in names:
            display = f'{character.name}（{suffix}）'
            suffix += 1
        names.add(display)
        for slot, slot_name in SLOTS:
            cell = reports[character.id]['cells'][slot]
            if cell['status'] in ('met','unset'):
                continue
            e = cell['equipment']
            candidates = [k for k, candidate in candidates_by_type[equipment_type(slot)] if improves(e, candidate)]
            tradeoffs = []
            if e['actual_grade'] == account.target_grade and account.comparison_mode != 'grade':
                for key, candidate in candidates_by_type[equipment_type(slot)]:
                    if candidate['actual_grade'] != account.target_grade or improves(e, candidate):
                        continue
                    if any(old is False and new is True for old, new in zip(conditions(e), conditions(candidate))):
                        tradeoffs.append(key)
            if slot=='pendant':
                for key,candidate in candidates_by_type['pendant']:
                    decision = pendant_upgrade(e, by_id[key])
                    if decision is None:
                        continue
                    if key in candidates:
                        candidates.remove(key)
                    if key in tradeoffs:
                        tradeoffs.remove(key)
                    (candidates if decision else tradeoffs).append(key)
            gaps.append(dict(character_id=character.id,character_name=display,slot=slot,slot_name=slot_name,
                             current_equipment=e if slot=='pendant' else None,current_label=cell['label'],actual_grade=e['actual_grade'],expected_version=0,
                             target_grade=account.target_grade,status=cell['status'],reasons=cell['reasons'],candidate_ids=candidates, tradeoff_ids=tradeoffs))
    if gaps_only:
        ids = {key for gap in gaps for key in gap['candidate_ids']+gap['tradeoff_ids']}
        result['warehouse'] = [item for item in warehouse if item['id'] in ids]
    return result


def make_inventory_router(engine, read_database):
    router = APIRouter(prefix='/api/accounts/{account_id}')

    def write_database():
        # 在读取库存前取得写锁，避免 WAL 读事务升级写事务造成忙快照。
        with Session(engine.execution_options(sqlite_immediate=True)) as session:
            yield session

    DB = Depends(read_database)
    WRITE = Depends(write_database)

    @router.get('/daily')
    def daily(account_id: str, skip_unconfigured_gaps: bool = False, include_gaps: bool = True, gaps_only: bool = False, session: Session = DB):
        return read_daily(session, account_id, skip_unconfigured_gaps, include_gaps, gaps_only)

    @router.post('/warehouse')
    def warehouse_add(account_id: str, payload: InventoryAdd, session: Session = WRITE):
        fingerprint, replay = start_operation(session, account_id, 'warehouse_add', payload)
        if replay is not None:
            return replay
        template = create_template(session, payload.equipment)
        config = create_config(session, template, payload.choices)
        stack, before = add_stock(session, account_id, config.id, payload.quantity)
        item = describe_item(session, stack)
        return finish_operation(session, account_id, 'warehouse_add', stack.id, payload, fingerprint, before, dump(stack),
                                f"{item['label']}：仓库 {before['quantity']} → {stack.quantity} 件", item)

    @router.post('/warehouse/clear')
    def warehouse_clear(account_id: str, payload: WarehouseClear, session: Session = WRITE):
        fingerprint, replay = start_operation(session, account_id, 'warehouse_clear', payload)
        if replay is not None:
            return replay
        stacks = list(session.scalars(select(WarehouseStack).where(
            WarehouseStack.account_id == account_id, WarehouseStack.quantity > 0).order_by(WarehouseStack.id)))
        if {stack.id: stack.version for stack in stacks} != payload.versions:
            raise HTTPException(409, '仓库已变化，请刷新库存后重新确认清空范围')
        if not stacks:
            raise HTTPException(422, '共享仓库已空')
        try:
            backup = backup_database(Path(engine.url.database), 'before-warehouse-clear')
        except (OSError, sqlite3.Error, RuntimeError) as error:
            raise HTTPException(503, '备份失败，仓库未清空；请检查目录权限和空间') from error
        before = [dump(stack) for stack in stacks]
        count = sum(stack.quantity for stack in stacks)
        # Preserve IDs and advance versions so older quantity forms cannot revive cleared stock.
        for stack in stacks:
            stack.quantity = 0
            stack.version += 1
        result = {'configurations': len(stacks), 'quantity': count, 'backup': backup.name}
        return finish_operation(session, account_id, 'warehouse_clear', account_id, payload, fingerprint,
                                {'stacks': before}, {'backup': backup.name, 'stacks': [dump(stack) for stack in stacks]},
                                f'清空共享仓库 {len(stacks)} 种配置，共 {count} 件', result)

    @router.post('/warehouse/{stack_id}/quantity')
    def warehouse_quantity(account_id: str, stack_id: str, payload: QuantityChange, session: Session = WRITE):
        fingerprint, replay = start_operation(session, account_id, f'warehouse_quantity:{stack_id}', payload)
        if replay is not None:
            return replay
        stack = owned(session, WarehouseStack, account_id, stack_id)
        check_version(stack.version, payload.expected_version)
        before = dump(stack)
        stack.quantity = payload.quantity
        stack.version += 1
        item = describe_item(session, stack)
        return finish_operation(session, account_id, 'warehouse_quantity', stack.id, payload, fingerprint, before, dump(stack),
                                f"{item['label']}：仓库 {before['quantity']} → {stack.quantity} 件", item)

    @router.post('/{target}/{item_id}/edit')
    def edit_inventory(account_id: str, target: str, item_id: str, payload: InventoryEdit, session: Session = WRITE):
        if target not in ('warehouse', 'drops'):
            raise HTTPException(404, '记录不存在')
        fingerprint, replay = start_operation(session, account_id, f'{target}_edit:{item_id}', payload)
        if replay is not None:
            return replay
        model = WarehouseStack if target == 'warehouse' else RaidDrop
        item = owned(session, model, account_id, item_id)
        check_version(item.version, payload.expected_version)
        if payload.quantity > item.quantity or item.quantity < 1:
            raise HTTPException(409, '更正件数超过当前数量，请核对最新记录')
        before = dump(item)
        template = create_template(session, payload.equipment)
        config = create_config(session, template, payload.choices)
        if config.id == item.config_id:
            result = describe_item(session, item)
            session.add(MutationReceipt(account_id=account_id, request_id=payload.request_id,
                                        fingerprint=fingerprint, result=json.dumps(result, ensure_ascii=False)))
            session.commit()
            return result
        item.quantity -= payload.quantity
        item.version += 1
        if target == 'drops' and not item.quantity:
            session.delete(item)
        session.flush()
        if target == 'warehouse':
            changed, _ = add_stock(session, account_id, config.id, payload.quantity)
        else:
            changed = add_drop(session, account_id, config.id, payload.quantity)
            memo_state(session, account_id).version += 1
        result = describe_item(session, changed)
        return finish_operation(session, account_id, f'{target}_edit', item_id, payload, fingerprint,
                                before, {'remaining': None if target == 'drops' and item.quantity == 0 else dump(item),
                                         'corrected': dump(changed)},
                                f"更正 {payload.quantity} 件装备配置；其他记录和角色穿戴保持原样", result)

    @router.post('/drops')
    def drop_add(account_id: str, payload: InventoryAdd, session: Session = WRITE):
        fingerprint, replay = start_operation(session, account_id, 'drop_add', payload)
        if replay is not None:
            return replay
        template = create_template(session, payload.equipment)
        config = create_config(session, template, payload.choices)
        note = add_drop(session, account_id, config.id, payload.quantity)
        memo_state(session, account_id).version += 1
        item = describe_item(session, note)
        before = {**dump(note), 'quantity': note.quantity - payload.quantity} if note.quantity > payload.quantity else None
        if before:
            before['version'] -= 1
        return finish_operation(session, account_id, 'drop_add', note.id, payload, fingerprint, before, dump(note),
                                f"记录掉落：{item['label']} × {note.quantity}；尚未计入库存", item)

    @router.post('/drops/{note_id}/quantity')
    def drop_quantity(account_id: str, note_id: str, payload: QuantityChange, session: Session = WRITE):
        fingerprint, replay = start_operation(session, account_id, f'drop_quantity:{note_id}', payload)
        if replay is not None:
            return replay
        note = owned(session, RaidDrop, account_id, note_id)
        check_version(note.version, payload.expected_version)
        before = dump(note)
        memo_state(session, account_id).version += 1
        if payload.quantity == 0:
            session.delete(note)
            after = None
        else:
            note.quantity = payload.quantity
            note.version += 1
            after = dump(note)
        return finish_operation(session, account_id, 'drop_quantity', note.id, payload, fingerprint, before, after,
                                f"掉落数量 {before['quantity']} → {payload.quantity}；仓库不变", {'quantity': payload.quantity})

    @router.post('/drops/batch-transfer')
    def drops_batch_transfer(account_id: str, payload: DropBatchTransfer, session: Session = WRITE):
        fingerprint, replay = start_operation(session, account_id, 'drops_batch_transfer', payload)
        if replay is not None:
            return replay
        notes = []
        for entry in payload.rows:
            note = owned(session, RaidDrop, account_id, entry.id)
            check_version(note.version, entry.expected_version)
            notes.append(note)
        check_transfer_targets(session, account_id, [(n, r.expected_stock) for n, r in zip(notes, payload.rows)])
        before, after = [], []
        total = sum(note.quantity for note in notes)
        for note in notes:
            stock, old = add_stock(session, account_id, note.config_id, note.quantity)
            before.append({'drop': dump(note), 'warehouse': old})
            after.append({'warehouse': dump(stock)})
            session.delete(note)
        memo_state(session, account_id).version += 1
        return finish_operation(session, account_id, 'drops_batch_transfer', account_id, payload, fingerprint,
                                before, after, f'所选 {len(notes)} 种配置，共 {total} 件已入库；其他掉落不变',
                                {'configurations': len(notes), 'quantity': total})

    @router.post('/drops/{note_id}/transfer')
    def drop_transfer(account_id: str, note_id: str, payload: DropTransfer, session: Session = WRITE):
        fingerprint, replay = start_operation(session, account_id, f'drop_transfer:{note_id}', payload)
        if replay is not None:
            return replay
        note = owned(session, RaidDrop, account_id, note_id)
        check_version(note.version, payload.expected_version)
        if payload.quantity > note.quantity:
            raise HTTPException(409, '转入数量超过当前掉落记录，请刷新检查')
        check_transfer_targets(session, account_id, [(note, payload.expected_stock)])
        before_note = dump(note)
        item = describe_item(session, note)
        stack, before_stock = add_stock(session, account_id, note.config_id, payload.quantity)
        note.quantity -= payload.quantity
        note.version += 1
        after_note = dump(note) if note.quantity else None
        if not note.quantity:
            session.delete(note)
        memo_state(session, account_id).version += 1
        return finish_operation(session, account_id, 'drop_transfer', note.id, payload, fingerprint,
                                {'drop': before_note, 'warehouse': before_stock}, {'drop': after_note, 'warehouse': dump(stack)},
                                f"确认获得 {item['label']} × {payload.quantity}；转入仓库，扣减对应掉落数量",
                                {'warehouse_id': stack.id, 'quantity': stack.quantity, 'remaining_drop': note.quantity})

    @router.post('/drops/clear')
    def drop_clear(account_id: str, payload: DropClear, session: Session = WRITE):
        fingerprint, replay = start_operation(session, account_id, 'drop_clear', payload)
        if replay is not None:
            return replay
        state = memo_state(session, account_id)
        check_version(state.version, payload.expected_version)
        before = [dump(row) for row in session.scalars(select(RaidDrop).where(RaidDrop.account_id == account_id))]
        session.execute(delete(RaidDrop).where(RaidDrop.account_id == account_id))
        state.version += 1
        return finish_operation(session, account_id, 'drop_clear', account_id, payload, fingerprint, before, [],
                                f'清空本账号的 {len(before)} 条掉落备忘；共享仓库不变', {'cleared': len(before), 'version': state.version})

    @router.get('/history/{event_id}/undo')
    def check_undo(account_id: str, event_id: str, session: Session = DB):
        active_account(session, account_id)
        return undo_plan(session, account_id, event_id)

    @router.post('/history/{event_id}/undo')
    def apply_undo(account_id: str, event_id: str, payload: UndoInput, session: Session = WRITE):
        fingerprint, replay = start_operation(session, account_id, 'undo:' + event_id, payload)
        if replay is not None:
            return replay
        result = undo_plan(session, account_id, event_id, payload.token)
        return finish_operation(session, account_id, 'undo', event_id, payload, fingerprint,
                                {'source': event_id}, result, '；'.join(result['changes']), result)

    @router.get('/history')
    def history(account_id: str, session: Session = DB):
        active_account(session, account_id)
        titles = {'undo': '已撤销', 'warehouse_add': '添加共享库存', 'warehouse_quantity': '修正仓库数量', 'warehouse_edit': '更正共享库存', 'drops_edit': '更正掉落配置', 'drop_add': '记录团本掉落', 'drop_quantity': '修改掉落数量', 'drop_transfer': '掉落转入仓库', 'drop_clear': '清空掉落', 'import_set': '整套导入', 'fix_set': '更新装备资料', 'undo_set': '撤销整套导入', 'warehouse_clear': '清空共享仓库', 'drop_merge_migration': '归并相同掉落', 'drops_batch_transfer': '所选掉落一键入库', 'raid_check': '副本进度更新'}
        rows = list(session.scalars(select(AuditEvent).where(AuditEvent.account_id == account_id).order_by(AuditEvent.created_at.desc(), AuditEvent.id).limit(50)))
        cycle_sockets = dict(session.execute(select(Cycle.id, Cycle.socket_exempt_types)).all())
        snapshots = {row.id: json.loads(row.snapshots) for row in rows}
        config_ids = set()
        for row in rows:
            data = snapshots[row.id]
            if row.operation in ('warehouse_quantity', 'drop_quantity', 'drop_add', 'warehouse_add', 'drop_transfer'):
                entry = data.get('before') or data.get('after') or {}
                if row.operation == 'drop_transfer':
                    entry = entry.get('drop') or {}
                if entry.get('config_id'):
                    config_ids.add(entry['config_id'])
        equipment_records = {config.id: (config, template) for config, template in session.execute(
            select(EquipmentConfig, Template).join(Template, Template.id == EquipmentConfig.template_id)
            .where(EquipmentConfig.id.in_(config_ids)))} if config_ids else {}
        names = dict(session.execute(select(Character.id, Character.name).where(Character.account_id == account_id)).all())
        result = []
        def equipment_name(config_id):
            if not config_id:
                return '未装备'
            pair = equipment_records.get(config_id)
            if pair is None:
                return '历史装备'
            config, template = pair
            applicable = socket_required(template.equipment_type, cycle_sockets[template.cycle_origin_id])
            hole = '不适用' if template.equipment_type == 'ring' else {
                None: '未知', True: '有', False: '无'}[template.has_constitution_socket]
            green = {None: '未知', True: '达标', False: '未达标'}[template.green_stats_ok]
            parts = ['体质孔：' + hole, '绿字：' + green]
            for prefix, title in [('enchant', '附魔'), ('rainbow', '五彩石')]:
                state = getattr(config, f'{prefix}_state')
                if state in ('not_applicable', 'unknown'):
                    continue
                name = getattr(config, f'{prefix}_name')
                value = getattr(config, f'{prefix}_constitution')
                text = '确认无' if state == 'none' else (name or '手填数值') + ('（按名称查原周期配置）' if value is None else f'（体质{value}）')
                parts.append(f'{title}{text}')
            base = label(template.short_label, template.has_constitution_socket, template.green_stats_ok, applicable)
            return base + '（' + '，'.join(parts) + '）'
        for row in rows:
            snapshot = snapshots[row.id]
            summary = snapshot.get('summary', '')
            if row.operation == 'raid_check':
                before, after = snapshot['before'], snapshot['after']
                changes = [name + ('：已完成' if after[key] else '：未完成') for key, name in [('raid_10', '10人'), ('raid_25pt', '25pt'), ('raid_25yx', '25yx')] if before[key] != after[key]]
                if 'raid_label' in after:
                    changes = [after['raid_label'] + ('：已完成' if after['cleared'] else '：未完成')]
                summary = f"{names.get(row.entity_id, after.get('name', '历史角色'))}：{'，'.join(changes)}"
            if row.operation in ('import_set','fix_set','undo_set'):
                summary = names.get(row.entity_id,'历史角色') + ' · 仓库和掉落不变'
            title = titles.get(row.operation)
            if row.operation in ('warehouse_quantity', 'drop_quantity', 'drop_add', 'warehouse_add', 'drop_transfer'):
                before, after = snapshot.get('before') or {}, snapshot.get('after') or {}
                if row.operation == 'drop_transfer':
                    before, after = before.get('drop') or {}, after.get('drop') or {}
                cid = (before or after).get('config_id')
                if cid in equipment_records:
                    _, t = equipment_records[cid]
                    part = dict(SLOTS).get(t.equipment_type, '戒指')
                    start, end = before.get('quantity', 0), after.get('quantity', 0)
                    if row.operation.endswith('_quantity') and start > end:
                        title = ('删除整组' if end == 0 else '减件') + ('库存' if row.operation.startswith('warehouse') else '掉落')
                    name = f'{t.name} · ' if t.name else ''
                    # Older drop additions have no before snapshot and may already include merged quantities.
                    amount = f'合计 {end} 件' if row.operation == 'drop_add' and not before else f'{start} → {end} 件'
                    summary = f"{part} · {name}{equipment_name(cid)} · {amount}"
                    if row.operation == 'drop_transfer':
                        summary += f' · 入库 {start-end} 件'
            if row.operation in titles:
                result.append({'id': row.id, 'created_at': row.created_at, 'title': title, 'summary': summary,
                               'undoable': bool(snapshot.get('undoable') and not snapshot.get('undone')),
                               'undone': bool(snapshot.get('undone'))})
        return result

    return router
