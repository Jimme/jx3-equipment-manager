"""Whole-character imports. No stock references, no per-slot writes."""
import copy
import hashlib
import json
import os
import threading
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, select

from . import catalog, library as facts_lib
from .library import key
from .creation import begin_creation, finish_creation
from .database import backup_database
from .domain import ComparisonRules, SLOTS, compare, equipment_type, label, socket_required
from .models import Account, Character, Cycle, Workspace, Loadout, BuffRule, LocalFact
from .services import audit, new_id, require

POS = ['weapon','weapon','ranged','chest','hat','necklace','ring','ring','belt','pendant','legs','feet','wrist']
SUB = ['weapon','ranged','chest','hat','necklace','ring','belt','pendant','legs','feet','wrist']
VITAL = 'atVitalityBase'
STONES = [0, 2, 5, 8, 11, 14, 17, 26, 38]
Nat = Annotated[int, Field(strict=True, ge=0, le=2147483647)]
Positive = Annotated[int, Field(strict=True, gt=0, le=2147483647)]


def check(ok, message='数据已变化，请刷新后重新核对'):
    if not ok:
        raise HTTPException(409, message)


def pack(data):
    return json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid')


class Item(Strict):
    nPos: Nat
    dwTabType: Literal[6,7,8]
    dwTabIndex: Positive
    dwTabSubIndex: Literal[-1]
    nStrengthLevel: Nat
    nMaxStrengthLevel: Nat
    dwPermanentEnchantID: Nat
    dwTemporaryEnchantID: Nat
    dwItemFEAEnchantID: Nat
    aDiamondEnchant: list[Nat] = Field(max_length=3)


class Fix(Strict):
    quality: Literal['orange','normal'] | None = None
    origin: str | None = None
    special: Literal[True] | None = None
    base: Nat | None = None
    refine: Nat | None = None
    enchant: Nat | None = None
    hole: Literal['yes','no','1','2','3'] | None = None


class Rules(Strict):
    initial: Nat | None = None
    step: Positive | None = None
    cap: Positive | None = None
    sleeve: Nat | None = None
    purple: list[Nat | None] = Field(default_factory=lambda:[None]*3,min_length=3,max_length=3)
    gold: list[Nat | None] = Field(default_factory=lambda:[None]*3,min_length=3,max_length=3)
    use: list[bool] = Field(default_factory=lambda:[False]*3,min_length=3,max_length=3)


class RuleEdit(Strict):
    rules: Rules
    version: Nat


class Import(Strict):
    items: list[Item] | None = Field(None,min_length=12,max_length=12)
    online: bool = False
    refresh: str | None = None
    force_item: bool = False
    retry_token: str | None = Field(default=None,max_length=100)
    reuse_token: str | None = Field(default=None,max_length=100)
    expected_item: int | None = None
    version: Nat
    cycle: str


class Apply(Strict):
    grade_revision: str | None = None
    cache_only: bool = False
    token: str
    fixes: dict[str,Fix] = Field(default_factory=dict,max_length=12)
    request_id: str = Field(default='',max_length=100)


class Undo(Strict):
    version: Nat
    request_id: str = Field(default='',max_length=100)


def slots(items):
    result = {}
    for item in items:
        pos = item.nPos
        check(pos<len(POS),'无效部位')
        kind = POS[pos]
        expected = 6 if kind in ('weapon','ranged') else 8 if kind in ('necklace','pendant','ring') else 7
        check(item.dwTabType==expected and item.nStrengthLevel<=item.nMaxStrengthLevel<=99
              and (kind=='weapon' or not item.dwItemFEAEnchantID), '部位类型、五彩石或精炼不匹配')
        slot = {6:'ring1',7:'ring2'}.get(pos,kind)
        check(slot not in result,'重复部位或两把武器，无法确定整套')
        result[slot]=item.model_dump()
    check(set(result)==set(dict(SLOTS)), '请导出完整的 12 个部位')
    return result


def identity(raw):
    return raw['dwTabType'],raw['dwTabIndex'],raw['dwTabSubIndex']


def same_item(a,b):
    return {**a,'nPos':0}=={**b,'nPos':0}


def pair_rings(raw, old):
    if not old:
        return
    a,b='ring1','ring2'
    def score(x,y):
        item = old[y]['raw']
        return 4 if same_item(raw[x],item) else int(identity(raw[x])==identity(item))
    if score(a,b)+score(b,a)>score(a,a)+score(b,b):
        raw[a],raw[b]=raw[b],raw[a]
    raw[a]['nPos'],raw[b]['nPos']=6,7


def references(raw):
    return [(raw['dwTabType'],raw['dwTabIndex'])]+[(9,i) for i in
        raw['aDiamondEnchant']+[raw['dwPermanentEnchantID'],raw['dwItemFEAEnchantID']] if i]


def sanitize_fix(raw, fix):
    removed=[]
    hole=fix.get('hole','')
    if hole.isdigit() and int(hole)>len(raw['aDiamondEnchant']):
        removed.append('孔序越界')
        del fix['hole']
    if not raw['nStrengthLevel'] and fix.get('refine'):
        removed.append('零精炼增量异常')
        del fix['refine']
    return removed


def build(raw, old, cycle, facts, warnings=None):
    pair_rings(raw,old)
    ambiguous=False
    if old:
        a,b='ring1','ring2'
        def score(x,y):
            prior=old[y]['raw']
            return 4 if same_item(raw[x],prior) else int(identity(raw[x])==identity(prior))
        ambiguous=(identity(old[a]['raw'])==identity(old[b]['raw']) and
                   any(raw[k]!=old[k]['raw'] for k in (a,b)) and
                   score(a,b)+score(b,a)==score(a,a)+score(b,b))
    rows={}
    for slot,item in raw.items():
        before=old.get(slot)
        same=before and identity(before['raw'])==identity(item)
        data={}
        for kind,idx in references(item):
            k=key(kind,idx)
            previous=before['facts'].get(k) if same else None
            value=facts_lib.combine(previous,facts.get(k)) if previous and k in facts else facts.get(k) or previous
            if value and (kind==9 or (value['subtype']==SUB.index(equipment_type(slot))
                                       and not (slot.startswith('ring') and value.get('socket')))):
                data[k]=value
        fix=dict(before['fix']) if same else {}
        if same:
            if ambiguous and slot.startswith('ring'):
                other=old['ring2' if slot=='ring1' else 'ring1']['fix']
                if fix!=other:
                    fix={k:v for k,v in fix.items() if other.get(k)==v}
                    if warnings is not None and '双戒手填不同，请重新核对差异项' not in warnings:
                        warnings.append('双戒手填不同，请重新核对差异项')
            removed=sanitize_fix(item,fix)
            if removed and warnings is not None:
                warnings.append(dict(SLOTS)[slot]+' · '+ '、'.join(removed)+'，已撤回该项，请核实')
            if item['nStrengthLevel']!=before['raw']['nStrengthLevel']:
                fix.pop('refine',None)
            if fix.get('hole')=='yes' and item['aDiamondEnchant']!=before['raw']['aDiamondEnchant']:
                if len(set(item['aDiamondEnchant']))>1:
                    fix.pop('hole',None)
            if item['dwPermanentEnchantID']!=before['raw']['dwPermanentEnchantID']:
                fix.pop('enchant',None)
                fix.pop('special',None)
        rows[slot]=dict(raw=item,origin=before['origin'] if same else cycle,facts=data,fix=fix)
    return rows


def plus(parts):
    return None if None in parts else sum(parts)


def view(rows, rules, cycles, account, active_cycle=None, grading=None):
    grading = grading or ComparisonRules(None)
    levels=[]
    nominal=[]
    parts={}
    sets=Counter()
    for slot,row in rows.items():
        item=row['raw']
        def get(k,i):
            return row['facts'].get(key(k,i),{})
        d=facts_lib.quality_pair(get(item['dwTabType'],item['dwTabIndex']))
        if d.get('set'):
            sets[d['set']]+=1
        gems=[get(9,i).get('level') if i else 0 for i in item['aDiamondEnchant']]
        # Some legacy stones have a different effective in-game tier than the catalog name.
        levels.extend(gems)
        nominal.extend(get(9,i).get("named_level",g) if i else 0 for i,g in zip(item['aDiamondEnchant'],gems))
        parts[slot]=(d,gems,get(9,item['dwPermanentEnchantID']),get(9,item['dwItemFEAEnchantID']))
    cells={}
    missing=[]
    total=0
    for slot,name in SLOTS:
        if not rows:
            cells[slot]=dict(equipment=None,choices=None,label='未导入',version=0,status='unset',reasons=['未导入'])
            continue
        row=rows[slot]
        d,gems,ench,rain=parts[slot]
        item,fix=row['raw'],row['fix']
        auto_base=d.get('amounts',{}).get(VITAL)
        base=fix.get('base',auto_base)
        n=item['nStrengthLevel']
        auto_refine=None
        if base is not None and n<=8 and d.get('limit',item['nMaxStrengthLevel'])==item['nMaxStrengthLevel']:
            auto_refine=(base*n*(7+3*n)+1000)//2000
        refine=0 if n==0 else fix.get('refine',auto_refine)
        socket=d.get('socket')
        holes=d.get('holes')
        indices=[i for i,h in enumerate(holes or []) if h==VITAL]
        h=fix.get('hole')
        if slot.startswith('ring'):
            socket=False
        elif h:
            socket=h!='no'
            indices=[int(h)-1] if h.isdigit() else []
        stone=None
        if socket is False:
            stone=0
        elif socket and indices and all(i<len(gems) and gems[i] is not None for i in indices):
            stone=sum(STONES[gems[i]] for i in indices) if all(item['aDiamondEnchant'][i]!=6214 for i in indices) else None
        elif socket and not indices and len(set(gems))==1 and gems[0] is not None:
            stone=STONES[gems[0]] if 6214 not in item['aDiamondEnchant'] else None
        auto_enchant=0 if not item['dwPermanentEnchantID'] else None
        if auto_enchant is None and ench and not ench.get('stone') and not ench.get('level'):
            auto_enchant=sum(e[0] for e in ench['effects'])
        enchant=fix.get('enchant',auto_enchant)
        rainbow=0
        if item['dwItemFEAEnchantID']:
            if not rain.get('stone'):
                rainbow=None
            else:
                for amount,typ,count,power in rain['effects']:
                    if typ!=5 or None in levels or count is None or power is None:
                        rainbow=None
                        break
                    if sum(bool(x) for x in levels)>=count:
                        if sum(levels)>=power:
                            rainbow+=amount
                        elif sum(nominal)>=power:
                            rainbow=None
                            break
        values={'基础':base,'精炼':refine,'体质孔':stone,'附魔':enchant,'五彩石':rainbow}
        if any(int(k.split('_')[0])<=sets[d['set']] for k in d.get('bonus',{}) if k.split('_')[0].isdigit()):
            values['套装']=None
        for title,value in values.items():
            if value is None:
                missing.append(name+' · '+title)
            else:
                total+=value
        grade,green=d.get('grade'),d.get('green')
        origin=fix.get('origin',row['origin'])
        needed=socket_required(slot,cycles.get(origin,''))
        equip=dict(id=str(item['dwTabIndex']),name=d.get('name',''),actual_grade=grade,green_stats_ok=green,
                   equipment_type=equipment_type(slot),cycle_origin_id=origin,has_constitution_socket=socket,
                   socket_applicable=needed,short_label=str(grade or '?'),note='',base_constitution_override=None,
                   catalog_constitution=base)
        text=label(str(grade),socket,green,needed) if grade else '?'
        grading.attach(equip, dict(item=item['dwTabIndex'], quality=fix.get('quality',d.get('quality'))))
        comparison=grading.evaluate(equip,account.target_grade,account.comparison_mode)
        if equip['comparison_basis'] in ('item','quality') and equip['comparison_grade'] != grade:
            text+=' ≈'+str(equip['comparison_grade'])
        equip.update(auto_quality=d.get('quality'),quality_code=d.get('quality_code'),previous_quality=d.get('previous_quality'))
        automatic={'基础':auto_base,'精炼':auto_refine,'附魔':auto_enchant}
        conflicts=[f'{k} · 手填 {values[k]} / 自动 {v}' for k,v in automatic.items() if v is not None and values[k]!=v]
        if h and d.get('socket') is not None and (socket!=d['socket'] or
                h.isdigit() and indices!=[i for i,x in enumerate(holes or []) if x==VITAL]):
            conflicts.append('手填体质孔与资料不一致')
        cells[slot]=dict(conflicts=conflicts,equipment=equip,choices=None,version=0,label=text,**comparison,values=values,
                         subtotal=plus(list(values.values())),gems=gems,fix=fix,raw=item,holes=holes,
                         enchant=ench.get('name'),rainbow=rain.get('name'))
    equipment=total if rows and not missing else None
    naked=plus([equipment,rules.initial])
    regular=plus([naked,rules.sleeve]+[(rules.gold if gold else rules.purple)[i] for i,gold in enumerate(rules.use)])
    return dict(cells=cells,known_subtotal=total,equipment_total=equipment,naked=naked,regular=regular,
                missing=missing,rules=rules.model_dump())

def context(db):
    cycle=db.get(Workspace,1).active_cycle_id
    value=db.get(BuffRule,cycle) if cycle else None
    rules=Rules.model_validate_json(value.settings) if value else Rules()
    cycles={c.id:c.socket_exempt_types for c in db.scalars(select(Cycle))}
    return cycle,rules,cycles


def undo_info(rows,previous):
    old=json.loads(previous)
    return dict(first=not old, slots=[name for slot,name in SLOTS if rows.get(slot)!=old.get(slot)])


def matrix(db, account, chars):
    active_cycle,rules,cycles=context(db)
    grading=ComparisonRules(db.get(Cycle,active_cycle) if active_cycle else None)
    records={r.character_id:r for r in db.scalars(select(Loadout).where(Loadout.character_id.in_([c.id for c in chars])))}
    result={}
    for c in chars:
        rec=records.get(c.id)
        rows=json.loads(rec.current) if rec else {}
        result[c.id]=dict(**view(rows,rules,cycles,account,active_cycle,grading),version=rec.version if rec else 0,
                          imported=bool(rows),canUndo=bool(rec and rec.previous),
                          undoInfo=undo_info(rows,rec.previous) if rec and rec.previous else None,updated=rec.updated if rec else '')
    return result


def active(db,aid,cid):
    account=require(db,Account,aid)
    c=require(db,Character,cid)
    check(c.account_id==aid and not account.archived and not c.archived,'账号或角色不可用')
    return account,db.get(Loadout,cid)


def grade_revision(db):
    cycle = db.get(Workspace, 1).active_cycle_id
    return hashlib.sha256(pack([cycle, db.get(Cycle, cycle).grade_rules if cycle else '']).encode()).hexdigest()


def rule_state(db, old, origins=None):
    cycle,rules,cycles=context(db)
    if origins is not None:
        origins.update(cycles)
    involved = {cycle} | {r['origin'] for r in old.values()} | {r['fix'].get('origin') for r in old.values()}
    return dict(cycle=cycle,rules=rules.model_dump(),exempt={k:v for k,v in cycles.items() if k in involved},generation=db.get(Workspace,1).version_seed)


def load_allowed():
    return os.getenv('JX3_PERSONAL_LIBRARY')=='1'


def now(*, precise=False):
    return datetime.now(timezone.utc).isoformat(timespec='microseconds' if precise else 'seconds')


def merge(db,draft):
    if not load_allowed() or not draft['facts']:
        return 0
    current={r.key:r for r in db.scalars(select(LocalFact).where(LocalFact.key.in_(draft['facts'])))}
    saved=0
    for code,value in draft['facts'].items():
        row=current.get(code)
        if row:
            # Another import may have completed after the preview.
            if row.value==pack(value):
                continue
            check(row.value==draft['original'].get(code),'本地资料已更新，请重新核对')
            row.value=pack(value)
            row.updated=now(precise=True)
        else:
            db.add(LocalFact(key=code,value=pack(value),updated=now(precise=True)))
        saved+=1
    return saved


def requirements(raw, scope):
    result={}
    for slot,item in raw.items():
        if scope not in (None,'all',slot):
            continue
        result[key(*identity(item)[:2])]=SUB.index(equipment_type(slot))
        for idx in item['aDiamondEnchant']:
            if idx:
                result[key(9,idx)]='gem'
        for field,kind in [('dwPermanentEnchantID','enchant'),('dwItemFEAEnchantID','rainbow')]:
            if item[field]:
                result[key(9,item[field])]=kind
    return result


def create_router(engine, DB, WRITE):
    router=APIRouter(prefix='/api')
    drafts={}
    queries=facts_lib.Queries()
    lock=threading.Lock()
    epoch=0
    invalidated={}

    def valid_epoch(draft):
        return draft['epoch'] >= invalidated.get('all',0) and all(
            draft['epoch'] >= invalidated.get(k,0) for k in draft['keys'])
    path='/accounts/{aid}/characters/{cid}/outfit'

    def stamp():
        return time.monotonic()

    def draft_for(db,aid,cid,token,fixes):
        draft=drafts.get(token)
        check(draft and draft['target']==(aid,cid) and draft['until']>=stamp() and valid_epoch(draft),
              '预览过期，请重新导入')
        account,rec=active(db,aid,cid)
        check(draft['version']==(rec.version if rec else 0) and draft['rules']==rule_state(db,json.loads(draft['current'])) and draft['prefs']==(account.target_grade,account.comparison_mode)
              and draft['current']==(rec.current if rec else '{}'))
        if draft['original']:
            latest = dict(db.execute(select(LocalFact.key, LocalFact.value).where(LocalFact.key.in_(draft['original']))).all())
            check(latest == draft['original'], '本次使用的资料已变化，请重新核对')
        rows=copy.deepcopy(draft['rows'])
        for slot,fix in fixes.items():
            check(slot in rows,'部位无效')
            raw=rows[slot]['raw']
            check(raw['nStrengthLevel'] or not fix.refine,'未精炼时增量只能为 0')
            check(not fix.hole or (not slot.startswith('ring') and
                  (not fix.hole.isdigit() or int(fix.hole)<=len(raw['aDiamondEnchant']))),'孔序无效')
            check(fix.enchant is None or raw['dwPermanentEnchantID'],'无永久附魔')
            check(slot=='pendant' or not (fix.origin or fix.special),'仅腰坠可填比较资料')
            if fix.origin:
                origin=db.get(Cycle,fix.origin)
                check(origin and fix.origin in draft['origins'] and origin.socket_exempt_types==draft['origins'][fix.origin],
                      '所属周期已变化，请重新核对')
            rows[slot]['fix']=fix.model_dump(exclude_none=True)
        return draft,account,rec,rows

    def preview(db,aid,cid,token,fixes):
        draft,account,rec,rows=draft_for(db,aid,cid,token,fixes)
        old=json.loads(draft['current'])
        changed=[k for k,r in rows.items() if r!=old.get(k)]
        replaced=any(k not in old or old[k]['raw']!=row['raw'] for k,row in rows.items())
        active_cycle,rules,cycles=context(db)
        return dict(**view(rows,rules,cycles,account,active_cycle,ComparisonRules(db.get(Cycle,active_cycle))),grade_revision=grade_revision(db),token=token,changed=changed,
                    replaced=replaced,warnings=draft['warnings'],**draft['stats'])

    @router.post(path+'/preview')
    def prepare(aid:str,cid:str,body:Import,db=DB):
        start=epoch
        account,rec=active(db,aid,cid)
        prefs=(account.target_grade,account.comparison_mode)
        current=rec.current if rec else '{}'
        old=json.loads(current)
        origins={}
        state=rule_state(db,old,origins)
        check(not (body.items and body.refresh),'导入和重新识别不能同时进行')
        check(body.cycle==state['cycle'] and body.version==(rec.version if rec else 0))
        raw=slots(body.items) if body.items else {k:v['raw'] for k,v in old.items()}
        check(raw and (not body.refresh or body.refresh in raw or body.refresh=='all'),'没有可识别的穿戴')
        if body.expected_item is not None:
            check(body.refresh in raw and raw[body.refresh]['dwTabIndex']==body.expected_item,'该部位装备已变化，请重新打开最新装备')
        matching=bool(body.items or body.refresh)
        needed=requirements(raw,body.refresh) if matching else {}
        original={r.key:r.value for r in db.scalars(select(LocalFact).where(LocalFact.key.in_(needed)))} if needed and load_allowed() else {}
        db.rollback()
        cached={}
        for code,entry in original.items():
            value=facts_lib.quality_pair(json.loads(entry))
            if facts_lib.compatible(code,value,needed[code]):
                cached[code]=value
        hits={k for k,v in cached.items() if not facts_lib.missing(v)}
        if body.force_item:
            check(body.online and body.refresh in raw and catalog.enabled(),'请选择单件装备并开启联网')
            item=raw[body.refresh]
            code=key(item['dwTabType'],item['dwTabIndex'])
            needed={code:needed[code]}
            hits.clear()
            cached={k:v for k,v in cached.items() if k==code}
        queried,errors={},[]
        stats=dict(lookups=0,requests=0,cooling=0,shared=0)
        query_keys=needed.keys()-hits
        reused=False
        carried={}
        if body.retry_token:
            check(body.items and body.online and catalog.enabled() and not body.reuse_token,'请确认联网状态后重试')
            with lock:
                prior=drafts.get(body.retry_token)
            pair_rings(raw,old)
            if not (prior and valid_epoch(prior) and prior['target']==(aid,cid)
                    and prior['until']>=stamp() and prior['original']==original
                    and prior['scope']==(None,False) and prior['current']==current
                    and prior['rules']==state and prior['version']==body.version
                    and raw=={slot:r['raw'] for slot,r in prior['rows'].items()}):
                raise HTTPException(410,'原资料已变化，请重新预览')
            carried=prior['queried']
            for code,value in carried.items():
                cached[code]=facts_lib.combine(cached.get(code),value)
                if not facts_lib.missing(cached[code]):
                    query_keys.discard(code)

        if needed and body.online and catalog.enabled():
            if body.reuse_token and query_keys:
                with lock:
                    prior=drafts.get(body.reuse_token)
                if not (prior and valid_epoch(prior) and prior['target']==(aid,cid)
                        and prior['until']>=stamp() and prior['original']==original
                        and prior['scope']==(body.refresh,body.force_item)
                        and prior['current']==current and query_keys<=prior['queried'].keys()):
                    raise HTTPException(410,'需要重新联网核对')
                queried={k:prior['queried'][k] for k in query_keys}
                reused=True
            else:
                queried,errors,stats=queries.fetch(query_keys,start,force=bool(body.refresh or body.retry_token))
        refreshed=set(carried)
        resolved=dict(cached)
        changes={k:resolved[k] for k in carried if load_allowed() and original.get(k)!=pack(resolved[k])}
        for code,value in queried.items():
            if not facts_lib.compatible(code,value,needed[code]):
                errors.append('编号与部位或附加类型不符，已忽略')
                continue
            refreshed.add(code)
            resolved[code]=facts_lib.combine(cached.get(code),value)
            if load_allowed() and original.get(code)!=pack(resolved[code]):
                changes[code]=resolved[code]
        rows=build(raw,old,body.cycle,resolved,errors)
        if body.refresh in raw:
            # A shared catalog key does not expand the requested snapshot scope.
            rows={**old,body.refresh:rows[body.refresh]}
        if body.force_item:
            code=next(iter(needed))
            previous=old[body.refresh]['facts'].get(code)
            fresh=queried.get(code) if code in refreshed else None
            refreshed_item=rows[body.refresh]['facts'].get(code)
            if not fresh:
                stats['refresh_note']='未取得新值，沿用原资料' if refreshed_item else '没有可用资料，请手动核实'
            elif facts_lib.missing(fresh) or refreshed_item!=fresh:
                stats['refresh_note']='仅取得部分资料，保留已有依据，请核对差异'
            else:
                stats['refresh_note']='联网核实未变化' if previous==refreshed_item else '联网获得新值，请核对后保存'
        if reused:
            stats['refresh_note']='沿用本次预览的有效查询结果，未再次联网'
        stats.update(reused=len(carried) if not reused else len(refreshed),
                     enabled=load_allowed(),hits=len(hits),matching=matching,saveable=len(changes),
                     unresolved=sum(k not in resolved or bool(facts_lib.missing(resolved[k])) for k in needed))
        comparison_revision=grade_revision(db)
        token=new_id()
        with lock:
            for k in list(drafts):
                if drafts[k]['until']<stamp() or len(drafts)>=64:
                    drafts.pop(k)
            drafts[token]=dict(target=(aid,cid),prefs=prefs,until=prior['until'] if reused or body.retry_token else stamp()+1800,
                               queried={k:resolved[k] for k in refreshed},scope=(body.refresh,body.force_item),epoch=start,keys=tuple(needed),origins=origins,current=current,
                               grade_revision=comparison_revision,version=body.version,rules=state,rows=rows,warnings=errors,stats=stats,facts=changes,original=original)
        return preview(db,aid,cid,token,{})

    @router.post(path+'/calculate')
    def calculate(aid:str,cid:str,body:Apply,db=DB):
        return preview(db,aid,cid,body.token,body.fixes)

    @router.post(path+'/apply')
    def apply(aid:str,cid:str,body:Apply,db=WRITE):
        check(len(body.request_id)>=8)
        fp,replay=begin_creation(db,f'outfit:{aid}:{cid}',body)
        if replay is not None:
            return replay
        draft,account,rec,rows=draft_for(db,aid,cid,body.token,body.fixes)
        old=json.loads(draft['current'])
        check((body.grade_revision or draft['grade_revision']) == grade_revision(db),
              '特殊装备规则已变，请重新计算')
        changed=rows!=old
        replaced=any(k not in old or old[k]['raw']!=v['raw'] for k,v in rows.items())
        if changed:
            _,_,cycles=context(db)
            previous=draft['current'] if replaced else (rec.previous if rec else '')
            validate_snapshots(dict(equipment_cycles=[dict(id=k,socket_exempt_types=v) for k,v in cycles.items()],
                                    buff_rules=[],loadouts=[dict(current=pack(rows),previous=previous)]))
        if body.cache_only:
            check(not changed and load_allowed() and draft['facts'],'请重新核对可补存的资料')
            saved=merge(db,draft)
            return finish_creation(db,body,fp,{'changed':False,'saved':saved})
        if not changed:
            return {'changed':False}
        backup_database(Path(engine.url.database),'before-loadout')
        if rec is None:
            rec=Loadout(character_id=cid,current='{}',previous='{}',version=0,updated='')
            db.add(rec)
        if replaced:
            rec.previous=rec.current
            rec.updated=now()
        rec.current=pack(rows)
        rec.version+=1
        merge(db,draft)
        audit(db,'import_set' if replaced else 'fix_set',cid,None,{'version':rec.version},aid)
        return finish_creation(db,body,fp,{'changed':True})

    @router.post(path+'/undo')
    def undo(aid:str,cid:str,body:Undo,db=WRITE):
        check(len(body.request_id)>=8)
        fp,replay=begin_creation(db,f'revert:{aid}:{cid}',body)
        if replay is not None:
            return replay
        _,rec=active(db,aid,cid)
        check(rec and rec.version==body.version and rec.previous)
        _,_,cycles=context(db)
        repairs=[]
        try:
            validate_snapshots(dict(
                characters=[dict(id=cid,name=require(db,Character,cid).name)],
                equipment_cycles=[dict(id=k,socket_exempt_types=v) for k,v in cycles.items()],
                buff_rules=[],loadouts=[dict(character_id=cid,current='{}',previous=rec.previous)]),repairs)
        except (ValueError,KeyError,TypeError,HTTPException) as exc:
            raise HTTPException(409,'上一套数据异常，未撤销。请在数据与备份中导出并预览修复。') from exc
        check(not repairs,'、'.join(repairs)+'。未撤销，请在数据与备份中导出并预览修复。')
        backup_database(Path(engine.url.database),'before-undo-loadout')
        rec.current,rec.previous=rec.previous,''
        rec.version+=1
        rec.updated=now()
        audit(db,'undo_set',cid,None,{'version':rec.version},aid)
        return finish_creation(db,body,fp,{'changed':True})

    @router.get('/cycles/{cid}/rules')
    def read_rules(cid:str,db=DB):
        require(db,Cycle,cid)
        r=db.get(BuffRule,cid)
        return dict(rules=json.loads(r.settings) if r else Rules().model_dump(),version=r.version if r else 0)

    @router.put('/cycles/{cid}/rules')
    def save_rules(cid:str,body:RuleEdit,db=WRITE):
        check(not require(db,Cycle,cid).archived,'请先恢复周期')
        r=db.get(BuffRule,cid)
        check(body.version==(r.version if r else 0))
        db.merge(BuffRule(cycle_id=cid,settings=body.rules.model_dump_json(),version=body.version+1))
        db.commit()
        return {'ok':True}

    def revision(rows):
        return hashlib.sha256(pack(sorted((r.key,r.updated,r.value) for r in rows)).encode()).hexdigest()

    @router.get('/library/items')
    def equipment_library(db=DB):
        if not load_allowed():
            return []
        fields = ('id','name','grade','subtype','green','socket','quality','quality_code','previous_quality')
        return [{k: fact[k] for k in fields if k in fact}
                for raw in db.scalars(select(LocalFact.value).where(LocalFact.key.like('std1:%')).order_by(LocalFact.updated.desc()))
                if 'subtype' in (fact:=facts_lib.quality_pair(json.loads(raw)))]

    @router.get('/library')
    def library(db=DB):
        rows=list(db.scalars(select(LocalFact).order_by(LocalFact.updated.desc()))) if load_allowed() else []
        data=[dict(key=r.key,revision=revision([r]),updated=r.updated,detail=(fact:=facts_lib.quality_pair(json.loads(r.value))),missing=facts_lib.missing(fact),size=len(r.value.encode()))
              for r in rows]
        return dict(enabled=load_allowed(),online=catalog.enabled(),data=data,revision=revision(rows))

    @router.delete('/library/{code}')
    def clear(code:str,expected:str='',db=WRITE):
        nonlocal epoch
        check(load_allowed())
        with lock:
            rows=list(db.scalars(select(LocalFact) if code=='all' else select(LocalFact).where(LocalFact.key==code)))
            check((rows or code=='all') and expected==revision(rows),'资料库已变化，请重读列表并重新确认')
            epoch+=1
            invalidated[code]=epoch
            db.execute(delete(LocalFact) if code=='all' else delete(LocalFact).where(LocalFact.key==code))
            db.commit()
        return {'ok':True}

    @router.post('/library/{code}/refresh')
    def refresh(code:str,db=DB):
        nonlocal epoch
        check(load_allowed() and catalog.enabled() and db.get(LocalFact,code),'资料不存在或未开启联网')
        check(code.startswith('std1:'),'旧版资料无法刷新，请删除后重新识别')
        start=epoch
        db.rollback()
        facts,errors,_=queries.fetch({code},start,force=True)
        check(code in facts,errors[0] if errors else '未查到资料，已保留原值')
        with lock:
            check(epoch==start)
            item=db.get(LocalFact,code)
            check(item is not None)
            before=json.loads(item.value)
            fresh=facts[code]
            check(before.get('subtype')==fresh.get('subtype'),'资料部位不符，已保留原值')
            check(not set(facts_lib.missing(fresh))-set(facts_lib.missing(before)),'返回资料不完整，已保留原值')
            merged=facts_lib.combine(before,fresh)
            check(merged!=before or fresh==before,'资料冲突，已保留原值')
            item.value=pack(merged)
            item.updated=now(precise=True)
            db.commit()
            epoch+=1
            invalidated[code]=epoch
        return {'ok':True}
    return router


def validate_snapshots(tables,repairs=None):
    cycles={r['id']:r['socket_exempt_types'] for r in tables['equipment_cycles']}
    names={r['id']:r['name'] for r in tables.get('characters',[])}
    for rule in tables['buff_rules']:
        Rules.model_validate_json(rule['settings'])
    for rec in tables['loadouts']:
        for field in ('current','previous'):
            if field=='previous' and rec[field]=='':
                continue
            rows=json.loads(rec[field])
            if rows=={}:
                continue
            check(isinstance(rows,dict) and set(rows)==set(dict(SLOTS)))
            expected=slots([Item.model_validate(r['raw']) for r in rows.values()])
            for slot,r in rows.items():
                check(set(r)=={'raw','facts','fix','origin'} and r['origin'] in cycles and r['raw']==expected[slot])
                fix=Fix.model_validate(r['fix'])
                check(fix.model_dump(exclude_none=True)==r['fix'])
                if repairs is not None and (not slot.startswith('ring') or not fix.hole):
                    issues=sanitize_fix(r['raw'],r['fix'])
                    if issues:
                        repairs.append(names.get(rec.get('character_id'),'角色')+' · '+('当前套' if field=='current' else '上一套')+' · '+dict(SLOTS)[slot]+' · '+'、'.join(issues))
                        rec[field]=pack(rows)
                        fix=Fix.model_validate(r['fix'])
                check(r['raw']['nStrengthLevel'] or not fix.refine,'未精炼时增量只能为 0')
                check(slot=='pendant' or not (fix.origin or fix.special))
                check(fix.origin is None or fix.origin in cycles)
                check(not fix.hole or (not slot.startswith('ring') and
                      (not fix.hole.isdigit() or int(fix.hole)<=len(r['raw']['aDiamondEnchant']))))
                check(fix.enchant is None or r['raw']['dwPermanentEnchantID'])
                valid={key(*ref) for ref in references(r['raw'])}
                for k,v in r['facts'].items():
                    check(k in valid and k.endswith(':'+str(v['id'])) and isinstance(v['name'],str))
                    if k.startswith('std1:9:'):
                        check(type(v['stone']) is bool and isinstance(v['effects'],list))
                        for n in ('level','named_level'):
                            if n in v:
                                check(type(v[n]) is int and 1<=v[n]<=8)
                        for a,t,c,p in v['effects']:
                            check(type(a) is int and a>=0 and all(x is None or type(x) is int for x in (t,c,p)))
                    else:
                        check(v.get('quality') in (None,'orange','normal'))
                        if 'quality_code' in v:
                            check(type(v['quality_code']) is int and 0<=v['quality_code']<=2147483647)
                            if facts_lib.quality_pair(v) != v:
                                check(repairs is not None, '品质码与分类冲突')
                                repairs.append(dict(SLOTS)[slot]+' · 品质码与分类冲突，移除自动分类待核实')
                                v.pop('quality')
                                rec[field]=pack(rows)
                        check(v.get('previous_quality') in (None,'orange','normal'))
                        check(v['subtype']==SUB.index(equipment_type(slot)) and type(v['grade']) is int and v['grade']>0)
                        check(all(v.get(f) is None or type(v[f]) is bool for f in ('green','socket')))
                        check(v.get('holes') is None or isinstance(v['holes'],list) and len(v['holes'])<=3)
                        check(all(type(a) is int and a>=0 for a in v.get('amounts',{}).values()))
            view(rows,Rules(),cycles,Account(target_grade=1,comparison_mode='combined'))
