"""Static catalog facts only. No character or equipment instance data."""
import threading
import time
from collections import defaultdict
from concurrent.futures import Future

from fastapi import HTTPException, Response

from . import catalog


def key(kind, idx):
    return f'std1:{kind}:{idx}'


def compatible(code, fact, subtype=None):
    if not isinstance(fact, dict) or not code.startswith('std1:'):
        return False
    _, kind, idx = code.split(':')
    if fact.get('id') != int(idx) or not isinstance(fact.get('name'), str):
        return False
    if kind == '9':
        if not isinstance(fact.get('effects'), list):
            return False
        if subtype == 'gem':
            return fact.get('level') in range(1, 9)
        if subtype == 'rainbow':
            return bool(fact.get('stone')) and not fact.get('level')
        if subtype == 'enchant':
            return not fact.get('stone') and not fact.get('level')
        return True
    return (fact.get('subtype') in range(11)
            and (subtype is None or fact['subtype'] == subtype)
            and not (fact['subtype'] == 5 and fact.get('socket')))


def missing(fact):
    if 'effects' in fact:
        if fact.get('stone') and any(None in effect for effect in fact['effects']):
            return ['激活条件']
        return []
    fields = {'grade': '品级', 'green': '绿字', 'limit': '精炼上限'}
    if fact.get('subtype') != 5:
        fields.update(socket='体质孔', holes='孔序')
    absent = [label for k, label in fields.items() if fact.get(k) is None]
    if fact.get('amounts', {}).get('atVitalityBase') is None:
        absent.append('基础体质')
    return absent


def quality_pair(value):
    if value and 'quality_code' in value:
        expected = {4: 'normal', 5: 'orange'}.get(value['quality_code'])
        if not expected or value.get('quality') != expected:
            return {k: v for k, v in value.items() if k != 'quality'}
    return value


def combine(before, fresh):
    """A partial response cannot erase known fields or silently change identity."""
    before, fresh = quality_pair(before), quality_pair(fresh)
    if not before or not fresh or before == fresh:
        return fresh or before
    if 'effects' in fresh or 'level' in fresh:
        if bool(before.get('level')) != bool(fresh.get('level')) or before.get('stone') != fresh.get('stone'):
            return before
        return before if missing(fresh) else fresh
    grade_changed = before.get('grade') and fresh.get('grade') and before['grade'] != fresh['grade']
    if before.get('subtype') != fresh.get('subtype') or (grade_changed and missing(fresh)):
        return before
    result = {**before, **{k: v for k, v in fresh.items() if v is not None}}
    if 'quality_code' in fresh or fresh.get('quality'):
        # Repeated provider responses are not user confirmation.
        if before.get('previous_quality'):
            result.pop('quality', None)
            result['previous_quality'] = before['previous_quality']
        else:
            result.pop('previous_quality', None)
        for field in ('quality_code', 'quality'):
            result.pop(field, None)
            if field in fresh and (field != 'quality' or not before.get('previous_quality')):
                result[field] = fresh[field]
        if before.get('quality') and before['quality'] != fresh.get('quality'):
            result['previous_quality'] = before['quality']
            result.pop('quality', None)
    if fresh.get('holes') is None and before.get('holes') is not None:
        result['holes'] = before['holes']
        result['socket'] = before.get('socket')
    if not fresh.get('set') and before.get('set') and missing(fresh):
        result['set'] = before['set']
        result['bonus'] = before.get('bonus', {})
    if 'amounts' in before:
        result['amounts'] = {**before['amounts'], **fresh.get('amounts', {})}
    return result


class Queries:
    """Per-workspace in-flight sharing and bounded, memory-only negative cache."""

    def __init__(self):
        self.lock = threading.Lock()
        self.network = threading.Lock()
        self.pending = {}
        self.retry = {}

    def fetch(self, keys, epoch, force=False):
        owned = {}
        waiting = {}
        with self.lock:
            now = time.monotonic()
            self.retry = {k:v for k,v in self.retry.items() if v > now and k[0] == epoch}
            for code in sorted(keys):
                k = epoch, code
                if k in self.pending:
                    waiting[code] = self.pending[k]
                elif force or k not in self.retry:
                    self.pending[k] = owned[code] = Future()
        groups = defaultdict(list)
        for code in owned:
            _, kind, idx = code.split(':')
            groups[int(kind)].append(int(idx))
        found, errors = {}, []
        requests = count = 0
        try:
            # Never keep an SQLite transaction open while waiting for the network.
            if groups:
                with self.network:
                    for kind, ids in groups.items():
                        response = Response()
                        try:
                            results = catalog.lookup(catalog.Lookup(kind=kind, ids=ids), response)
                        except HTTPException as exc:
                            errors.append(exc.detail)
                            if exc.status_code in (403, 429):
                                break
                            continue
                        finally:
                            if getattr(response, 'catalog_sent', True):
                                requests += 1
                                count += len(ids)
                        for value in results:
                            code = key(kind, value['id'])
                            if code in owned and compatible(code, value):
                                found[code] = value
                        with self.lock:
                            for idx in ids:
                                k = epoch, key(kind, idx)
                                if k[1] not in found or missing(found[k[1]]):
                                    self.retry[k] = time.monotonic() + 600
                                else:
                                    self.retry.pop(k, None)
                            while len(self.retry) > 4096:
                                self.retry.pop(next(iter(self.retry)))
        finally:
            with self.lock:
                for code, future in owned.items():
                    future.set_result((found.get(code), tuple(errors)))
                    self.pending.pop((epoch, code), None)
        for code, future in waiting.items():
            value, warnings = future.result()
            if value:
                found[code] = value
            errors.extend(warnings)
        stats = dict(lookups=count, requests=requests, shared=len(waiting),
                     cooling=len(keys)-len(waiting)-len(owned))
        return found, list(dict.fromkeys(errors)), stats
