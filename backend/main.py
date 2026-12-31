from contextlib import asynccontextmanager
import asyncio
from contextlib import suppress
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select, text, update
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from .database import ROOT, get_data_dir, make_engine, migrate
from .domain import SLOT_KEYS, SLOTS, compare, equipment_type, label
from .models import Account, AuditEvent, Character, Cycle, CycleBaseStat, EquipmentConfig, RaidDrop, Template, WarehouseStack, Workspace
from .services import BASE_STAT_MATCH, new_id, dump, require, audit, create_template, create_config, choices_for, template_snapshot, template_view
from .inventory import make_inventory_router, read_daily
from .models import CreationReceipt, MutationReceipt
import json
from . import loadouts
from .cycle_data import make_cycle_data_router, socket_scope
from .data_management import make_data_router
from .creation import begin_creation, finish_creation
from .management import edit_entity, make_management_router
from . import raid_cd
from .catalog import router as catalog_router
from .raid_cd import make_raid_router, raid_state, reconcile, sync_raid_cd
from .schemas import GradeUpdate, AccountPreferences, AccountPreferencesPatch, ActiveCycle, CycleInput, EquipInput, ManagementPatch, MutationInput, NamedInput, RaidCheckInput, TemplateInput


def create_app(data_dir: Path | None = None):
    engine = make_engine(data_dir or get_data_dir())

    @asynccontextmanager
    async def lifespan(_):
        migrate(engine)
        with Session(engine) as session, session.begin():
            if session.get(Workspace, 1) is None:
                session.add(Workspace(id=1, active_cycle_id=None))
        sync_raid_cd(engine)
        async def tick():
            while True:
                await asyncio.sleep(20)
                try:
                    await asyncio.to_thread(sync_raid_cd, engine)
                except Exception:
                    import logging
                    logging.getLogger(__name__).exception('Raid CD reconciliation failed; retrying on next tick')
        task = asyncio.create_task(tick())
        try:
            yield
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
            engine.dispose()

    app = FastAPI(title="剑网三坦克装备管理", version="0.1.42", lifespan=lifespan)
    app.include_router(catalog_router)
    app.state.engine = engine

    def database():
        with Session(engine) as session:
            yield session

    DB = Depends(database)
    def write_database():
        with Session(engine.execution_options(sqlite_immediate=True)) as session:
            yield session
    WRITE = Depends(write_database)

    @app.exception_handler(IntegrityError)
    async def integrity_error(_, __):
        return JSONResponse(status_code=409, content={"detail": "数据约束冲突，操作未保存，请刷新检查"})

    @app.exception_handler(OperationalError)
    async def database_error(_, error):
        if "locked" in str(error).lower():
            return JSONResponse(status_code=409, content={"detail": "数据库正忙，操作未保存，请稍后重试"})
        return JSONResponse(status_code=503, content={"detail": "数据库暂时不可用，请检查应用日志与 data 目录"})

    @app.get("/api/health")
    def health(session: Session = DB):
        session.execute(text("SELECT 1"))
        return {"status": "ok", "version": app.version}

    @app.get("/api/workspace")
    def workspace(session: Session = DB):
        now = raid_cd.utc_now()
        sync_raid_cd(engine, now)
        return read_workspace(session, now)

    def read_workspace(session, now):
        from .management import account_rows
        from .models import LocalFact
        from sqlalchemy import func
        library_stamp = None
        if loadouts.load_allowed():
            library_stamp = list(session.execute(select(func.count(LocalFact.key), func.max(LocalFact.updated))).one())
        return {
            "app_version": app.version,
            "library_stamp": library_stamp,
            "grade_revision": loadouts.grade_revision(session),
            "active_cycle_id": session.get(Workspace, 1).active_cycle_id,
            "cycles": [dump(c) for c in session.scalars(select(Cycle).order_by(Cycle.name, Cycle.id))],
            "accounts": account_rows(session),
            "slots": [{"key": key, "name": name} for key, name in SLOTS],
            "raid_cd": raid_state(session, now=now),
        }

    @app.put("/api/workspace/active-cycle")
    def active_cycle(payload: ActiveCycle, session: Session = DB):
        cycle = require(session, Cycle, payload.cycle_id)
        if cycle.archived:
            raise HTTPException(409, '请先恢复归档周期，再设为当前')
        workspace = session.get(Workspace, 1)
        before = dump(workspace)
        workspace.active_cycle_id = payload.cycle_id
        audit(session, "select_cycle", "1", before, dump(workspace))
        session.commit()
        return dump(workspace)

    @app.put("/api/cycles/{cycle_id}/grade-rules")
    def grade_rules(cycle_id: str, payload: GradeUpdate, session: Session = WRITE):
        cycle = require(session, Cycle, cycle_id)
        if cycle.archived or cycle.version != payload.version:
            raise HTTPException(409, '周期已变化，请刷新核对规则')
        def canonical(rows):
            return {(r['slot'], r.get('item')): r['grade'] for r in rows}
        if canonical(json.loads(cycle.grade_rules)) == canonical([r.model_dump() for r in payload.rules]):
            return dump(cycle)
        before = dump(cycle)
        cycle.grade_rules = json.dumps([r.model_dump(exclude_none=True) for r in payload.rules], separators=(',', ':'))
        cycle.version += 1
        audit(session, 'grade_rules', cycle_id, before, dump(cycle))
        session.commit()
        return dump(cycle)

    @app.post("/api/cycles", status_code=201)
    def add_cycle(payload: CycleInput, session: Session = WRITE):
        fingerprint, replay = begin_creation(session, 'cycle', payload)
        if replay is not None:
            return replay
        cycle = Cycle(id=new_id(), name=payload.name, archived=False, socket_exempt_types=payload.socket_exempt_types or '')
        if payload.copy_id:
            source=require(session,Cycle,payload.copy_id)
            cycle.socket_exempt_types=source.socket_exempt_types
            cycle.copied_from_id=source.id
        session.add(cycle)
        session.flush()
        if payload.copy_id:
            rules=session.get(loadouts.BuffRule,payload.copy_id)
            if rules:
                session.add(loadouts.BuffRule(cycle_id=cycle.id,settings=rules.settings))
        workspace = session.get(Workspace, 1)
        workspace.active_cycle_id = cycle.id
        audit(session, "create_cycle", cycle.id, None, dump(cycle))
        return finish_creation(session, payload, fingerprint, dump(cycle))

    @app.put("/api/cycles/{cycle_id}")
    def edit_cycle(cycle_id: str, payload: CycleInput, session: Session = WRITE):
        cycle = require(session, Cycle, cycle_id)
        if cycle.archived:
            raise HTTPException(409, '归档周期只读，请先恢复再编辑')
        if payload.socket_exempt_types is not None and payload.expected_version is None:
            raise HTTPException(409, '修改比较规则需要周期版本，请重新读取')
        if payload.expected_version is not None and cycle.version != payload.expected_version:
            raise HTTPException(409, '周期配置已变化，请重新读取后编辑')
        before = dump(cycle)
        cycle.name = payload.name
        if payload.socket_exempt_types is not None:
            changed = set(cycle.socket_exempt_types.split(',')) ^ set(payload.socket_exempt_types.split(','))
            if payload.expected_scope and socket_scope(session, cycle_id, changed)['scope'] != payload.expected_scope:
                raise HTTPException(409, '免孔规则影响范围已变化，请重新核对')
            cycle.socket_exempt_types = payload.socket_exempt_types
        cycle.version += 1
        operation = "edit_cycle_socket_rules" if payload.socket_exempt_types is not None else "rename_cycle"
        audit(session, operation, cycle.id, before, dump(cycle))
        session.commit()
        return dump(cycle)

    @app.post("/api/accounts", status_code=201)
    def add_account(payload: NamedInput, session: Session = WRITE):
        fingerprint, replay = begin_creation(session, 'account', payload)
        if replay is not None:
            return replay
        account = Account(id=new_id(), **payload.model_dump(exclude={'expected_version', 'request_id'}), target_grade=None, comparison_mode="combined")
        session.add(account)
        session.flush()
        audit(session, "create_account", account.id, None, dump(account), account.id)
        return finish_creation(session, payload, fingerprint, dump(account))

    @app.put("/api/accounts/{account_id}")
    def edit_account(account_id: str, payload: NamedInput, session: Session = WRITE):
        account = require(session, Account, account_id)
        if payload.expected_version is None:
            raise HTTPException(409, '旧版管理表单缺少版本，请刷新页面后核对再保存')
        return edit_entity(session, account, ManagementPatch.model_validate(payload.model_dump(exclude={'request_id'})), account.id)

    @app.put("/api/accounts/{account_id}/preferences")
    def preferences(account_id: str, payload: AccountPreferences, session: Session = WRITE):
        return save_preferences(account_id, payload.model_dump(), session)

    @app.patch("/api/accounts/{account_id}/preferences")
    def patch_preferences(account_id: str, payload: AccountPreferencesPatch, session: Session = WRITE):
        return save_preferences(account_id, payload.model_dump(exclude_unset=True), session)

    def save_preferences(account_id, values, session):
        current = require(session, Account, account_id)
        if current.archived or values.pop("expected_version", current.version) != current.version:
            raise HTTPException(409, "账号已变化，请刷新核对后再保存")
        for field in ("target_grade", "comparison_mode"):
            actual = getattr(current, field)
            if values.pop("expected_" + field, actual) != actual:
                raise HTTPException(409, f"该设置已被修改，最新值为 {actual if actual is not None else '未设置'}，请核对后重新提交")
        if not values:
            return dump(require(session, Account, account_id))
        account = session.scalar(update(Account).where(Account.id == account_id).values(**values).returning(Account))
        if account is None:
            raise HTTPException(404, "记录不存在，请刷新后重试")
        result = dump(account)
        session.commit()
        return result

    def account_character(session, account_id, character_id):
        account = require(session, Account, account_id)
        character = require(session, Character, character_id)
        if character.account_id != account_id:
            raise HTTPException(404, "此账号下没有该角色")
        return account, character

    @app.get("/api/accounts/{account_id}/characters")
    def characters(account_id: str, session: Session = DB):
        sync_raid_cd(engine)
        require(session, Account, account_id)
        return [dump(c) for c in session.scalars(select(Character).where(Character.account_id == account_id).order_by(Character.sort_order, Character.name, Character.id))]

    @app.post("/api/accounts/{account_id}/characters", status_code=201)
    def add_character(account_id: str, payload: NamedInput, session: Session = WRITE):
        fingerprint, replay = begin_creation(session, 'character:' + account_id, payload)
        if replay is not None:
            return replay
        account = require(session, Account, account_id)
        if account.archived:
            raise HTTPException(409, "请先恢复账号")
        character = Character(id=new_id(), account_id=account_id, **payload.model_dump(exclude={'request_id', 'expected_version'}))
        session.add(character)
        session.flush()
        audit(session, "create_character", character.id, None, dump(character), account_id)
        return finish_creation(session, payload, fingerprint, dump(character))

    @app.put("/api/accounts/{account_id}/characters/{character_id}")
    def edit_character(account_id: str, character_id: str, payload: NamedInput, session: Session = WRITE):
        _, character = account_character(session, account_id, character_id)
        if payload.expected_version is None:
            raise HTTPException(409, '旧版管理表单缺少版本，请刷新页面后核对再保存')
        return edit_entity(session, character, ManagementPatch.model_validate(payload.model_dump(exclude={'request_id'})), account_id)

    @app.get("/api/accounts/{account_id}/raid-progress")
    def get_raid_progress(account_id: str, session: Session = DB):
        now = raid_cd.utc_now()
        sync_raid_cd(engine, now)
        require(session, Account, account_id)
        setting = None
        rows = session.execute(
            select(Character.id, Character.raid_version, Character.raid_10, Character.raid_25pt, Character.raid_25yx, Character.raid_extra)
            .where(Character.account_id == account_id)
        ).mappings()
        result = {'app_version': app.version, 'raid_cd': raid_state(session, setting, now), 'characters': [dict(row) for row in rows]}
        session.commit()
        return result

    @app.put("/api/accounts/{account_id}/characters/{character_id}/raid-checks/{difficulty}")
    def set_raid_check(account_id: str, character_id: str, difficulty: str,
                       payload: RaidCheckInput, session: Session = WRITE):
        now = raid_cd.utc_now()
        setting = reconcile(session, now)
        account, character = account_character(session, account_id, character_id)
        if account.archived or character.archived:
            raise HTTPException(409, "请先恢复账号和角色")
        state = raid_state(session, setting, now)
        if state['clock_warning']:
            raise HTTPException(409, '服务时间异常，请先核对服务器时钟，进度未修改')
        entry = next((x for x in state['entries'] if x['key'] == difficulty), None)
        if not entry or not entry['visible']:
            raise HTTPException(422, '副本已删除或隐藏，请刷新')
        period = entry['period']
        if (payload.period is not None and payload.period != period) or (
            (setting.enabled or setting.schedule is not None) and payload.period is None
        ) or (setting.schedule is not None and payload.expected_version is None):
            session.commit()
            raise HTTPException(409, '副本 CD 已变化，请读取本期进度后核对')
        if payload.expected_version is not None and character.raid_version != payload.expected_version:
            session.commit()
            raise HTTPException(409, '副本进度已变化，请读取最新记录后核对')
        before = dump(character)
        if raid_cd.checked(character, difficulty) != payload.cleared:
            raid_cd.mark(character, difficulty, payload.cleared)
            character.raid_version += 1
            audit(session, 'raid_check', character_id, before, {**dump(character), 'raid_label': entry['name'], 'cleared': payload.cleared}, account_id)
        session.commit()
        return {"cleared": payload.cleared, 'raid_version': character.raid_version, 'period': period}

    @app.get("/api/grades")
    def grades(session: Session = DB):
        return list(session.scalars(select(Template.actual_grade).distinct().order_by(Template.actual_grade.desc())))

    @app.get("/api/accounts/{account_id}/matrix")
    def matrix(account_id: str, include_archived: bool = False, session: Session = DB):
        sync_raid_cd(engine)
        return read_matrix(session, account_id, include_archived)

    @app.get("/api/cycles/{cycle_id}/grade-impact")
    def grade_impact(cycle_id: str, version: int, slot: str, previous: str = "", session: Session = DB):
        cycle = require(session, Cycle, cycle_id)
        if cycle.version != version:
            raise HTTPException(409, "周期已变化，请刷新")
        wanted = {slot, previous} - {""}
        groups = {}

        def add(kind, item, quality, grade, name, quantity):
            key = kind, item, quality, grade
            entry = groups.setdefault(key, dict(equipment=dict(equipment_type=kind, item_id=item,
                quality=quality, actual_grade=grade, name=name), quantity=0, records=0))
            entry["quantity"] += quantity
            entry["records"] += 1

        worn = select(loadouts.Loadout.current).join(Character).join(Account).where(
            Account.archived.is_(False), Character.archived.is_(False))
        for current in session.scalars(worn):
            for pos, row in json.loads(current).items():
                kind = equipment_type(pos)
                if kind not in wanted:
                    continue
                raw = row["raw"]
                item = raw["dwTabIndex"]
                fact = loadouts.facts_lib.quality_pair(row["facts"].get(loadouts.key(raw["dwTabType"], item), {}))
                add(kind, item, row["fix"].get("quality", fact.get("quality")), fact.get("grade"), fact.get("name"), 1)
        for stack in (WarehouseStack, RaidDrop):
            query = select(Template.equipment_type, Template.pendant, Template.actual_grade,
                           Template.name, stack.quantity).select_from(stack).join(Account).join(
                EquipmentConfig, EquipmentConfig.id == stack.config_id).join(Template).where(
                Account.archived.is_(False), stack.quantity > 0, Template.equipment_type.in_(wanted))
            for kind, payload, grade, name, quantity in session.execute(query):
                facts = json.loads(payload or "{}")
                add(kind, facts.get("item"), facts.get("quality"), grade, name, quantity)
        return dict(rows=list(groups.values()), at=raid_cd.utc_now())

    @app.get("/api/accounts/{account_id}/snapshot")
    def snapshot(account_id: str, gaps: bool = False, session: Session = DB):
        # SQLite BEGIN covers all matching inputs. This endpoint never runs CD writes.
        return {"workspace": read_workspace(session, raid_cd.utc_now()),
                "daily": read_daily(session, account_id, include_gaps=gaps),
                "matrix": read_matrix(session, account_id, True),
                "grades": grades(session)}

    @app.get("/api/receipts/{request_id}")
    def receipt(request_id: str, account_id: str | None = None, session: Session = DB):
        row = (session.get(MutationReceipt, (account_id, request_id)) if account_id
               else session.get(CreationReceipt, request_id))
        if not row:
            return {"status": "unknown"}
        return {"status": "invalid" if json.loads(row.result).get("_restored_request") else "saved"}

    def read_matrix(session, account_id, include_archived):
        account = require(session, Account, account_id)
        query = select(Character).where(Character.account_id == account_id).order_by(Character.sort_order, Character.name, Character.id)
        if not include_archived:
            query = query.where(Character.archived.is_(False))
        all_characters = list(session.scalars(query))
        characters = [character for character in all_characters if not character.archived]
        reports = loadouts.matrix(session, account, characters)
        result = {"account": dump(account), "characters": [dict(dump(c), imported=reports[c.id]['imported']) for c in characters],
                  "cells": {k: v.pop('cells') for k,v in reports.items()}, "growth": reports}
        if include_archived:
            result["all_characters"] = [dump(c) for c in all_characters]
        return result

    app.include_router(make_inventory_router(engine, database))
    app.include_router(loadouts.create_router(engine,DB,WRITE))
    cycles = make_cycle_data_router(engine, database)
    app.include_router(cycles)

    app.include_router(make_data_router(engine, database))
    app.include_router(make_management_router(engine))
    app.include_router(make_raid_router(engine))

    @app.get("/api/{path:path}", include_in_schema=False)
    def unknown_api(path: str):
        raise HTTPException(404, "接口不存在")

    dist = ROOT / "frontend" / "dist"
    if (dist / "assets").is_dir():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

    @app.get("/", include_in_schema=False)
    def index():
        if not (dist / "index.html").is_file():
            return JSONResponse(status_code=503, content={"detail": "前端尚未构建，请先执行 README 中的构建步骤"})
        return FileResponse(dist / "index.html", headers={"Cache-Control": "no-cache"})

    return app


app = create_app()
