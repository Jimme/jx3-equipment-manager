"""Shared raid configuration and per-character progress, in Asia/Shanghai."""
import json
from datetime import datetime, timedelta, timezone
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import Character, RaidCDSetting
from .schemas import RaidCDInput, RaidListInput
from .services import audit, dump, require

SHANGHAI = ZoneInfo('Asia/Shanghai')
ORIGINAL = ('10', '25pt', '25yx')


def utc_now():
    return datetime.now(timezone.utc)


def boundaries(now, days, clock):
    local = now.astimezone(SHANGHAI)
    hour, minute = map(int, clock.split(':'))
    today = local.replace(hour=hour, minute=minute, second=0, microsecond=0)
    candidates = [today - timedelta(days=(today.weekday() - day) % 7) for day in days]
    past = [d if d <= local else d - timedelta(days=7) for d in candidates]
    return (max(past).astimezone(timezone.utc).isoformat(),
            (min(past) + timedelta(days=7)).astimezone(timezone.utc).isoformat())


def period_boundaries(now, ten):
    return boundaries(now, [0, 4] if ten else [0], '06:00')


def entries(setting):
    if setting.schedule is not None:
        return json.loads(setting.schedule)
    return [dict(key=k, name='10人' if k == '10' else k, visible=True, auto=True,
                 days=[0, 4] if k == '10' else [0], time='06:00',
                 cursor=setting.cursor_10 if k == '10' else setting.cursor_25) for k in ORIGINAL]


def validate_schedule(setting, characters):
    allowed = set()
    if setting['schedule'] is not None:
        rows = json.loads(setting['schedule'])
        if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
            raise ValueError()
        for row in rows:
            cursor = row.pop('cursor')
            if not row['key'] or datetime.fromisoformat(cursor).tzinfo is None:
                raise ValueError()
            if row['key'] not in ORIGINAL:
                allowed.add(row['key'])
        parsed = RaidListInput(entries=rows, expected_version=0)
        if [e.model_dump() for e in parsed.entries] != rows:
            raise ValueError()
    else:
        rows = [dict(key=k) for k in ORIGINAL]
    present = {r['key'] for r in rows}
    for c in characters:
        saved = json.loads(c['raid_extra'])
        if not isinstance(saved, list) or len(saved) != len(set(saved)) or not set(saved) <= allowed:
            raise ValueError()
        if any(c['raid_' + k] for k in ORIGINAL if k not in present):
            raise ValueError()


def checked(character, key):
    if key in ORIGINAL:
        return getattr(character, 'raid_' + key)
    return key in json.loads(character.raid_extra)


def mark(character, key, cleared):
    if key in ORIGINAL:
        setattr(character, 'raid_' + key, cleared)
    else:
        keys = set(json.loads(character.raid_extra))
        (keys.add if cleared else keys.discard)(key)
        character.raid_extra = json.dumps(sorted(keys))


def clear_keys(session, keys):
    count = 0
    if keys:
        for c in session.scalars(select(Character)):
            changed = False
            for key in keys:
                if checked(c, key):
                    mark(c, key, False)
                    changed = True
            if changed:
                c.raid_version += 1
                count += 1
    return count


def warning(setting, rows, now):
    return setting.enabled and any(t and datetime.fromisoformat(t) > now
                                   for t in [setting.changed_at, *(r['cursor'] for r in rows)])


def due(setting, rows, now):
    if not setting.enabled or warning(setting, rows, now):
        return set()
    return {r['key'] for r in rows if r['auto'] and
            r['cursor'] != boundaries(now, r['days'], r['time'])[0]}


def advance(setting, rows, now, keys):
    for r in rows:
        if r['key'] in keys:
            r['cursor'] = boundaries(now, r['days'], r['time'])[0]
    setting.cursor_10 = period_boundaries(now, True)[0]
    setting.cursor_25 = period_boundaries(now, False)[0]
    if setting.schedule is not None:
        setting.schedule = json.dumps(rows, ensure_ascii=False)
    setting.changed_at = now.isoformat()


def reconcile(session, now=None):
    now = now or utc_now()
    setting = require(session, RaidCDSetting, 1)
    rows = entries(setting)
    keys = due(setting, rows, now)
    if keys:
        before = dump(setting)
        count = clear_keys(session, keys)
        advance(setting, rows, now, keys)
        audit(session, 'raid_cd_reset', '1', before, {**dump(setting), 'characters_changed': count})
    return setting


def sync_raid_cd(engine, now=None):
    now = now or utc_now()
    with Session(engine) as reader:
        setting = require(reader, RaidCDSetting, 1)
        if not due(setting, entries(setting), now):
            return
    with Session(engine.execution_options(sqlite_immediate=True)) as session:
        reconcile(session, now)
        session.commit()


def raid_state(session, setting=None, now=None):
    now = now or utc_now()
    setting = setting or require(session, RaidCDSetting, 1)
    rows = entries(setting)
    state = dump(setting)
    state.pop('schedule')
    state.update(timezone='Asia/Shanghai', clock_warning=warning(setting, rows, now), entries=[])
    for row in rows:
        current, upcoming = boundaries(now, row['days'], row['time'])
        auto = setting.enabled and row['auto']
        period = f'{setting.version}:{current}' if auto else f'manual:{setting.version}'
        state['entries'].append({k: v for k, v in row.items() if k != 'cursor'} |
                                dict(period=period, next=upcoming if auto else None))
        if row['key'] in ('10', '25pt'):
            suffix = '10' if row['key'] == '10' else '25'
            state['period_' + suffix] = period
            state['next_' + suffix] = upcoming
    return state


def make_raid_router(engine):
    router = APIRouter(prefix='/api/raid-cd')

    def database():
        with Session(engine.execution_options(sqlite_immediate=True)) as session:
            yield session

    @router.get('')
    def get_state():
        now = utc_now()
        sync_raid_cd(engine, now)
        with Session(engine) as session:
            return raid_state(session, now=now)

    def current(session, version, now):
        setting = reconcile(session, now)
        if setting.version != version or warning(setting, entries(setting), now):
            raise HTTPException(409, '副本设置或服务器时间有变化，请重新核对')
        return setting

    @router.put('')
    def configure(payload: RaidCDInput, session: Session = Depends(database)):
        now = utc_now()
        setting = current(session, payload.expected_version, now)
        if setting.enabled != payload.enabled:
            before = dump(setting)
            setting.enabled = payload.enabled
            setting.version += 1
            rows = entries(setting)
            advance(setting, rows, now, {r['key'] for r in rows})
            audit(session, 'raid_cd_configure', '1', before, dump(setting))
        result = raid_state(session, setting, now)
        session.commit()
        return result

    @router.put('/entries')
    def configure_entries(payload: RaidListInput, session: Session = Depends(database)):
        now = utc_now()
        setting = current(session, payload.expected_version, now)
        old = {r['key']: r for r in entries(setting)}
        retained = {e.key for e in payload.entries if e.key}
        removed = {payload.delete_key} if payload.delete_key is not None else set()
        if not retained <= old.keys() or old.keys() - retained != removed:
            raise HTTPException(409, '副本列表有变化或未明确确认删除，请刷新')
        before = dump(setting)
        rows = []
        for entry in payload.entries:
            row = entry.model_dump()
            row['key'] = entry.key or uuid4().hex
            row['cursor'] = boundaries(now, entry.days, entry.time)[0]
            rows.append(row)
        clear_keys(session, removed)
        setting.schedule = json.dumps(rows, ensure_ascii=False)
        setting.changed_at = now.isoformat()
        setting.version += 1
        audit(session, 'raid_cd_configure', '1', before, dump(setting))
        result = raid_state(session, setting, now)
        session.commit()
        return result

    return router
