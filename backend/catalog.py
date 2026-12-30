"""Optional, read-only lookup. Never accept a URL, role or raw export."""
import http.client
import json
import os
import re
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from threading import Lock
from time import monotonic
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

router = APIRouter(prefix='/api/catalog')
KINDS = {6: 'weapon', 7: 'armor', 8: 'trinket', 9: 'enchant'}
GREEN = {'atPhysicsShieldBase', 'atMagicShield', 'atHasteBase'}
_lock = Lock()
_retry_at = 0.0


class PublicLookup(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal[6,7,8]
    ids: list[Annotated[int, Field(strict=True, gt=0, le=2147483647)]]=Field(min_length=1,max_length=12)


class Lookup(BaseModel):
    model_config = ConfigDict(extra='forbid')
    kind: Literal[6, 7, 8, 9]
    ids: list[Annotated[int, Field(strict=True, gt=0, le=2147483647)]] = Field(min_length=1, max_length=72)


def enabled():
    return os.getenv('JX3_CATALOG_ENABLED') == '1'


@router.get('/status')
def status(response: Response):
    response.headers['Cache-Control'] = 'no-store'
    return {'enabled': enabled()}


def attribute(row, field, green):
    raw = row.get(field)
    if field not in row:
        return None
    value = row.get('_' + field)
    if raw in (False, None, 0, '') and not value:
        return ''
    if type(raw) is not int or raw <= 0:
        return None
    if green and isinstance(value, dict):
        value = value.get('attr')
    if isinstance(value, list) and value and isinstance(value[0], str) and value[0].startswith('at'):
        return value[0]
    return None


def project(row, details=False):
    grade, subtype, name = row.get('Level'), row.get('SubType'), row.get('Name')
    if type(grade) is not int or not 0 < grade <= 2147483647 or type(subtype) is not int:
        return None
    if not isinstance(name, str) or not name.strip() or len(name) > 100:
        return None
    holes = [attribute(row, f'DiamondAttributeID{i}', False) for i in range(1, 4)]
    attrs, amounts = set(), {}
    for i in range(1, 17):
        field = f'Magic{i}Type'
        key = attribute(row, field, True)
        attrs.add(key)
        if key not in GREEN | {'atVitalityBase'}:
            continue
        raw = row.get('_' + field)
        attr = raw.get('attr') if isinstance(raw, dict) else None
        amount = None
        if attr and len(attr) >= 3 and attr[1] == attr[2] and key not in amounts:
            number = str(attr[1])
            if number.isascii() and number.isdecimal() and len(number) <= 10 and int(number) <= 2147483647:
                amount = int(number)
        amounts[key] = amount
    amounts = {key: value for key, value in amounts.items() if value is not None}
    if None in attrs:
        amounts.clear()
    extra = any(v and k.lstrip('_').startswith('DiamondAttributeID')
                and k.lstrip('_') not in {f'DiamondAttributeID{i}' for i in (1, 2, 3)}
                for k, v in row.items())
    hint = row.get('GetType')
    info = {}
    if details:
        # Retain physical indices even if a preceding socket is unused.
        last = max((i for i,k in enumerate(holes,1) if k), default=0)
        info['holes'] = None if extra or None in holes else holes[:last]
        info['set'] = row.get('SetID') or 0
        info['limit'] = row.get('MaxStrengthLevel')
        info['bonus'] = {}
        data = row.get('_SetData') or {}
        if isinstance(data, dict):
            for k,v in data.items():
                if isinstance(v,dict) and 'atVitalityBase' in str(v):
                    info['bonus'][k] = v.get('attr')
    if type(row.get('Quality')) is int and 0 <= row['Quality'] <= 2147483647:
        info['quality_code'] = row['Quality']
    if info.get('quality_code') in (4, 5):
        info['quality'] = 'orange' if row['Quality'] == 5 else 'normal'
    return dict(**info, **({'amounts': amounts} if amounts else {}), id=row['ID'], name=name, grade=grade, subtype=subtype,
                hint=hint[:40] if isinstance(hint, str) else '',
                socket=None if extra or None in holes else 'atVitalityBase' in holes,
                green=None if None in attrs else GREEN <= attrs)


def attachment(row):
    name = row.get('Name')
    if not isinstance(name, str) or not name or len(name)>100:
        return None
    stone = re.fullmatch(r'五行石[（(]([一二三四五六七八])级[）)]', name)
    result = dict(id=row['ID'], name=name, effects=[], stone=bool(row.get('is_stone')))
    if stone:
        level=' 一二三四五六七八'.index(stone[1])
        result['level']={6216:6,6214:4}.get(row['ID'],level)
        result['named_level']=level
    for n in '123':
        prefix = 'Attribute'+n
        if row.get(prefix+'ID') != 'atVitalityBase':
            continue
        value = str(row.get(prefix+'Value1'))
        if not value.isdecimal() or value != str(row.get(prefix+'Value2')):
            return None
        result['effects'].append([int(value),row.get('DiamondType'+n),
                                  row.get('DiamondCount'+n),row.get('DiamondIntensity'+n)])
    if not stone and not row.get('Attribute1ID') and not row.get('_Attrs'):
        return None
    return result


def normalize(payload, ids, kind=0):
    records = payload if isinstance(payload, list) else [payload]
    found = {}
    for row in records:
        if not isinstance(row, dict):
            continue
        key = row.get('ID')
        if type(key) is int and key in ids:
            found[key] = None if key in found else (attachment(row) if kind == 9 else project(row, bool(kind)))
    return [value for value in found.values() if value]


def retry_seconds(header):
    try:
        return max(1, float(int(header)))
    except (ValueError, OverflowError):
        try:
            return max(1, int((parsedate_to_datetime(header) - datetime.now(timezone.utc)).total_seconds()) + 1)
        except (ValueError, OverflowError, TypeError, IndexError):
            return 60


@router.post('/lookup')
def public_lookup(query:PublicLookup,response:Response):
    return lookup(Lookup(**query.model_dump()),response)


def lookup(query: Lookup, response: Response):
    global _retry_at
    response.catalog_sent = False
    response.headers['Cache-Control'] = 'no-store'
    if not enabled():
        raise HTTPException(403, '魔盒查询未启用')
    if not _lock.acquire(blocking=False):
        raise HTTPException(429, '正在查询，请稍后重新识别')
    try:
        if monotonic() < _retry_at:
            raise HTTPException(429, '魔盒查询冷却中，请稍后再试')
        ids = sorted(set(query.ids))
        conn = http.client.HTTPSConnection('node.jx3box.com', timeout=5)
        try:
            response.catalog_sent = True
            conn.request('POST', '/resource/std/' + KINDS[query.kind],
                         json.dumps({'ids': ids}), {'Content-Type': 'application/json'})
            result = conn.getresponse()
            if result.status == 429:
                _retry_at = monotonic() + retry_seconds(result.getheader('Retry-After') or '')
                raise HTTPException(429, '魔盒已限流，本次停止查询')
            if result.status in (401, 403):
                raise HTTPException(403, '魔盒拒绝了查询')
            if result.status != 200:
                raise HTTPException(502, '魔盒服务暂不可用')
            body = result.read(524289)
            if len(body) > 524288:
                raise HTTPException(502, '魔盒响应过大')
            return normalize(json.loads(body), ids, query.kind)
        finally:
            conn.close()
    except (OSError, http.client.HTTPException, ValueError, RecursionError) as exc:
        raise HTTPException(502, '魔盒查询失败，可稍后重新识别') from exc
    finally:
        _lock.release()
