import json
from uuid import uuid4

import pytest
from fastapi import HTTPException

from backend import catalog, loadouts as L
from backend.domain import equipment_type
from backend.models import Account
from .conftest import equipment_url, outfit, seed_worn, whole
from .test_data_management import export
from .test_inventory import add, daily


def preview(setup, data):
    r=setup['client'].post(outfit(setup)+'/preview',json=data)
    assert r.status_code==200,r.text
    return r.json()


def save(setup, data, **fixes):
    body=dict(request_id=str(uuid4()),token=data['token'],fixes=fixes)
    r=setup['client'].post(outfit(setup)+'/apply',json=body)
    assert r.status_code==200,r.text
    return r.json()


def test_unverified_is_not_zero(client,setup):
    v=preview(setup,whole(setup))
    assert v['naked'] is None and v['regular'] is None and v['equipment_total'] is None
    assert v['cells']['hat']['values']['基础'] is None
    assert v['cells']['ring1']['values']['体质孔']==0
    assert not export(client)['tables']['loadouts']
    assert not client.get('/api/data/backups').json()


@pytest.mark.parametrize('field,bad',[
    ('nPos',2),('nStrengthLevel',7),('dwTabIndex',True),('dwTabType',7),
    ('nMaxStrengthLevel',100),('raw_code','never'),('aDiamondEnchant',[1]*4),
    ('dwTabSubIndex',1),('dwPermanentEnchantID',-1)])
def test_malformed(client,setup,field,bad):
    data=whole(setup)
    data['items'][0][field]=bad
    assert client.post(outfit(setup)+'/preview',json=data).status_code in (409,422)
    assert not export(client)['tables']['loadouts']


def test_retired_routes_and_cross_account(client,setup):
    assert client.put(equipment_url(setup),json={}).status_code in (404,405)
    assert not any('/equip' in p or '/growth' in p for p in client.app.openapi()['paths'])
    other=client.post('/api/accounts',json={'name':'另一个'}).json()
    assert client.post(outfit(setup).replace(setup['account']['id'],other['id'])+'/preview',json=whole(setup)).status_code==409
    data=whole(setup)
    data['items'].pop()
    assert client.post(outfit(setup)+'/preview',json=data).status_code==422


def test_atomic_import_undo_ring_order_and_memos(client,setup):
    add(client,setup,quantity=3)
    add(client,setup,target='drops')
    before=daily(client,setup)
    url=outfit(setup)
    seed=seed_worn(client,setup)
    assert client.post(url+'/apply',json=seed).json()['changed']
    data=whole(setup,1)
    data['items'][5]['nPos'],data['items'][6]['nPos']=7,6
    same=preview(setup,data)
    assert not same['changed'] and not save(setup,same)['changed']
    assert len(client.get('/api/data/backups').json())==1
    data['items'][3]['dwTabIndex']+=100
    changed=preview(setup,data)
    assert changed['changed']==['hat'] and changed['cells']['hat']['fix']=={}
    save(setup,changed)
    assert client.post(url+'/apply',json=dict(token=changed['token'],request_id=str(uuid4()))).status_code==409
    undo=dict(version=2,request_id=str(uuid4()))
    assert client.post(url+'/undo',json=undo).is_success
    assert client.post(url+'/undo',json=undo).is_success
    assert not preview(setup,whole(setup,3))['changed']
    assert client.post(url+'/undo',json=dict(version=3,request_id=str(uuid4()))).status_code==409
    after=daily(client,setup)
    for k in ('warehouse','drops'):
        assert before[k]==after[k]


def test_rules_and_stale_preview(client,setup):
    v=preview(setup,whole(setup))
    path='/api/cycles/'+setup['cycle']['id']+'/rules'
    rules=dict(initial=18,step=96,cap=100,sleeve=45,purple=[143,126,162])
    assert client.put(path,json=dict(rules=rules,version=0)).is_success
    assert client.put(path,json=dict(rules=rules,version=0)).status_code==409
    assert client.post(outfit(setup)+'/apply',json=dict(token=v['token'],request_id=str(uuid4()))).status_code==409
    assert not export(client)['tables']['loadouts']
    assert client.put(path,json=dict(rules={'step':0},version=1)).status_code==422


def test_stones_and_weapon_threshold(setup):
    raw=L.slots(L.Import(**whole(setup)).items)
    facts={}
    for slot,r in raw.items():
        facts[L.key(*L.identity(r)[:2])]=dict(id=r['dwTabIndex'],name=slot,subtype=L.SUB.index(equipment_type(slot)),
            grade=1,green=True,socket=False,holes=[],amounts={L.VITAL:0})
    for slot,base,idx in [('wrist',550,6216),('weapon',929,6216),('belt',641,6223)]:
        r=raw[slot]
        r['aDiamondEnchant']=[idx]
        facts[L.key(*L.identity(r)[:2])].update(socket=True,holes=[L.VITAL],amounts={L.VITAL:base})
    facts[L.key(9,6216)]=catalog.attachment(dict(ID=6216,Name='五行石（七级）'))
    facts[L.key(9,6223)]=catalog.attachment(dict(ID=6223,Name='五行石（六级）'))
    facts[L.key(9,1)]=dict(stone=True,effects=[[35,5,3,18]])
    raw['weapon']['dwItemFEAEnchantID']=1
    rules=L.Rules(initial=18,step=96,cap=100,sleeve=45,purple=[143,126,162])
    def report():
        return L.view(L.build(raw,{},'c',facts),rules,{'c':'wrist'},Account(target_grade=1,comparison_mode='strict'))
    v=report()
    assert [v['cells'][s]['subtotal'] for s in ('wrist','weapon','belt')]==[588,1016,682]
    assert v['regular']==v['naked']+476
    rules.use[0]=True
    assert report()['regular'] is None and report()['naked']==v['naked']
    facts[L.key(9,1)]['effects'][0][-1]=19
    assert report()['naked'] is None
    facts[L.key(9,1)]['effects'][0][-1]=21
    assert report()['naked']==v['naked']-35


def test_library_is_private_and_offline(client,setup,monkeypatch):
    monkeypatch.setenv('JX3_PERSONAL_LIBRARY','1')
    monkeypatch.setenv('JX3_CATALOG_ENABLED','1')
    calls=[]
    def lookup(query,response):
        calls.append(query.kind)
        return [dict(id=104,subtype=3,grade=100,name='样本',socket=False,green=False,holes=[],limit=6,amounts={L.VITAL:0})] if query.kind==7 else []
    monkeypatch.setattr(catalog,'lookup',lookup)
    v=preview(setup,dict(whole(setup),online=True))
    assert sorted(calls)==[6,7,8]
    assert client.get('/api/library').json()['data']==[]
    save(setup,v)
    assert client.get('/api/library/items').json()==[dict(id=104,subtype=3,grade=100,name='样本',socket=False,green=False)]
    monkeypatch.setenv('JX3_PERSONAL_LIBRARY','0')
    assert client.get('/api/library/items').json()==[]
    monkeypatch.setenv('JX3_PERSONAL_LIBRARY','1')
    assert 'personal_catalog' not in export(client)['tables']
    assert preview(setup,whole(setup,1))['hits']==1 and len(calls)==3
    assert client.delete('/api/library/all',params={'expected':client.get('/api/library').json()['revision']}).is_success
    assert preview(setup,whole(setup,1))['hits']==0
    assert preview(setup,whole(setup,1))['cells']['hat']['equipment']['name']=='样本'


@pytest.mark.parametrize('bad',['[]','{"hat":{}}','null','broken'])
def test_bad_nested_restore(client,setup,bad):
    seed_worn(client,setup)
    data=export(client)
    data['tables']['loadouts'][0]['current']=bad
    assert client.post('/api/data/import-preview',json=data).status_code==422
    assert not preview(setup,whole(setup,1))['changed']


def test_memo_unknown_is_distinct_and_restorable(client,setup):
    a,_=add(client,setup,has_constitution_socket=None,green_stats_ok=None)
    b,_=add(client,setup,has_constitution_socket=False,green_stats_ok=False)
    assert a['id']!=b['id']
    rows=daily(client,setup)['warehouse']
    assert any(row['equipment']['green_stats_ok'] is None and row['label'].endswith('?') for row in rows)
    assert client.post('/api/data/import-preview',json=export(client)).is_success


def test_missing_item_can_use_known_gems_and_enchant(setup):
    items=whole(setup)
    chest=items['items'][2]
    chest.update(aDiamondEnchant=[6223,6225],nStrengthLevel=6,dwPermanentEnchantID=16501)
    raw=L.slots(L.Import(**items).items)
    facts={L.key(9,6223):{'level':6},L.key(9,6225):{'level':8},L.key(9,16501):{'effects':[[72,None,None,None]]}}
    rows=L.build(raw,{},'C',facts)
    def read():
        return L.view(rows,L.Rules(),{'C':''},Account(target_grade=1,comparison_mode='strict'))['cells']['chest']
    rows['chest']['fix']={'base':931,'refine':70,'hole':'yes'}
    assert read()['subtotal'] is None
    rows['chest']['fix']['hole']='2'
    assert read()['subtotal']==1111
    rows['chest']['fix'].pop('refine')
    assert read()['subtotal']==1111
    rows['chest']['fix']['refine']=0
    assert read()['subtotal']==1041 and read()['conflicts']
    raw['chest']['nStrengthLevel']=4
    assert 'refine' not in L.build(raw,{**rows,'chest':{**rows['chest'],'raw':chest}},'C',facts)['chest']['fix']


def test_actual_hole_order():
    row=dict(ID=100,Name='样本',Level=1,SubType=2,DiamondAttributeID1=0,
             DiamondAttributeID2=1,_DiamondAttributeID2=[L.VITAL],DiamondAttributeID3=0)
    assert catalog.project(row,True)['holes']==['',L.VITAL]


def test_deleted_cache_invalidates_pending_draft(client,setup,monkeypatch):
    monkeypatch.setenv('JX3_PERSONAL_LIBRARY','1')
    v=preview(setup,whole(setup))
    assert client.delete('/api/library/all',params={'expected':client.get('/api/library').json()['revision']}).is_success
    body={'token':v['token'],'request_id':str(uuid4())}
    assert client.post(outfit(setup)+'/apply',json=body).status_code==409
    assert not export(client)['tables']['loadouts']


def test_restore_invalidates_even_first_import(client,setup):
    from .test_data_management import apply,review
    v=preview(setup,whole(setup))
    doc=export(client)
    doc['tables']['game_accounts'][0]['name']='恢复账号'
    assert apply(client,review(client,doc)).is_success
    body={'token':v['token'],'request_id':str(uuid4())}
    assert client.post(outfit(setup)+'/apply',json=body).status_code==409


def test_pendant_exemption_cycle_and_undo_info(client,setup):
    aid=setup['account']['id']
    cid=setup['character']['id']
    url='/api/accounts/'+aid
    assert client.put(url+'/preferences',json=dict(target_grade=100,comparison_mode='grade')).is_success
    v=preview(setup,whole(setup))
    save(setup,v,pendant=dict(quality='orange',origin=setup['cycle']['id'],base=100))
    m=client.get(url+'/matrix').json()
    assert m['growth'][cid]['undoInfo']['first']
    assert m['cells'][cid]['pendant']['status']=='unset'
    path='/api/cycles/'+setup['cycle']['id']+'/grade-rules'
    rule=dict(slot='pendant',quality='orange',grade=100)
    assert client.put(path,json=dict(version=0,rules=[rule])).is_success
    assert client.put(path,json=dict(version=0,rules=[])).status_code==409
    assert client.put(path,json=dict(version=1,rules=[rule,rule])).status_code==422
    assert client.get(url+'/matrix').json()['cells'][cid]['pendant']['status']=='met'
    item=dict(slot='pendant',item=109,grade=90)
    assert client.put(path,json=dict(version=1,rules=[rule,item])).is_success
    assert client.get(url+'/matrix').json()['cells'][cid]['pendant']['status']=='gap'
    client.post('/api/cycles',json={'name':'下一期'})
    new=client.get(url+'/matrix').json()['cells'][cid]['pendant']
    assert new['status']=='unset' and new['equipment']['comparison_basis']=='actual'
    assert new['values']==m['cells'][cid]['pendant']['values']


@pytest.mark.parametrize('mode',['strict','combined','grade'])
def test_unconfirmed_pendant_and_single_refresh(client,setup,monkeypatch,mode):
    monkeypatch.setenv('JX3_PERSONAL_LIBRARY','1')
    monkeypatch.setenv('JX3_CATALOG_ENABLED','1')
    calls=[]
    def lookup(query,response):
        calls.append(query.kind)
        return [dict(id=109,subtype=7,quality='orange',grade=90,name='样本',socket=False,green=False,holes=[],limit=6,amounts={L.VITAL:100})] if query.kind==8 else []
    monkeypatch.setattr(catalog,'lookup',lookup)
    url='/api/accounts/'+setup['account']['id']
    assert client.put(url+'/preferences',json=dict(target_grade=100,comparison_mode=mode)).is_success
    v=preview(setup,dict(whole(setup),online=True))
    p=v['cells']['pendant']
    assert p['status']=='gap'
    assert p['reasons']==['品级不足']
    save(setup,v)
    calls.clear()
    request=dict(cycle=setup['cycle']['id'],version=1,online=True,refresh='pendant',force_item=True)
    assert not preview(setup,request)['changed']
    assert calls==[8]


@pytest.mark.parametrize('count',[0,1,2])
def test_hole_roundtrip(client,setup,count,tmp_path):
    from fastapi.testclient import TestClient
    from backend.main import create_app
    from .test_data_management import review,apply
    data=whole(setup)
    hat=data['items'][3]
    hat['aDiamondEnchant']=[0,0]
    save(setup,preview(setup,data),hat=dict(hole='2',base=123))
    data['version']=1
    hat['aDiamondEnchant']=[0]*count
    v=preview(setup,data)
    assert v['cells']['hat']['fix']==({'base':123,'hole':'2'} if count==2 else {'base':123})
    if count!=2:save(setup,v)
    doc=export(client)
    snapshot=client.post('/api/data/backups').json()
    assert not review(client,doc)['repairs']
    raw=client.get('/api/data/backups/'+snapshot['name'],params={'expected':snapshot['revision']}).content
    for kind in ('json','sqlite'):
        with TestClient(create_app(tmp_path/('empty-'+kind))) as destination:
            pre=review(destination,doc) if kind=='json' else destination.post('/api/data/restore-preview',content=raw).json()
            assert apply(destination,pre).is_success
            saved=export(destination)['tables']['loadouts'][0]
            for k in ('current','previous'):
                assert saved[k]==doc['tables']['loadouts'][0][k]
            assert not review(destination,export(destination))['repairs']
    for kind in ('import','restore'):
        client.post('/api/accounts',json={'name':'临时'+kind})
        if kind=='import':
            pre=review(client,doc)
        else:
            pre=client.post('/api/data/backups/'+snapshot['name']+'/restore-preview',params={'expected':snapshot['revision']}).json()
        assert not pre['repairs']
        assert apply(client,pre).is_success
        got=export(client)['tables']['loadouts'][0]
        for k in ('current','previous'):
            assert got[k]==doc['tables']['loadouts'][0][k]
    if count<2:
        rec=doc['tables']['loadouts'][0]
        row=json.loads(rec['current'])
        row['hat']['fix']['hole']='2'
        rec['current']=L.pack(row)
        assert review(client,doc)['repairs']


def test_zero_refine_and_ring_ambiguity(client,setup):
    data=whole(setup)
    data['items'][3]['nStrengthLevel']=0
    data['items'][6]['dwTabIndex']=106
    v=preview(setup,data)
    for action in ['calculate','apply']:
        body=dict(token=v['token'],request_id=str(uuid4()),fixes={'hat':{'refine':99}})
        assert client.post(outfit(setup)+'/'+action,json=body).status_code==409
    save(setup,v,ring1=dict(base=100),ring2=dict(base=200))
    data['version']=1
    assert not preview(setup,data)['changed']
    data['items'][6]['dwTabIndex']=999
    v=preview(setup,data)
    assert not v['cells']['ring1']['fix'] and v['warnings']
    from .test_data_management import review
    doc=export(client)
    rec=doc['tables']['loadouts'][0]
    rows=json.loads(rec['current'])
    rows['ring1']['raw']['nStrengthLevel']=0
    rows['ring1']['fix']['refine']=99
    rec['previous']=L.pack(rows)
    pre=review(client,doc)
    assert '上一套' in pre['repairs'][0]
    assert '零精炼' in pre['repairs'][0]
    assert export(client)['tables']['loadouts'][0]['previous']!=rec['previous']


def test_single_refresh_keeps_other_ring(client,setup,monkeypatch):
    monkeypatch.setenv('JX3_CATALOG_ENABLED','1')
    data=whole(setup)
    data['items'][6]['dwTabIndex']=106
    save(setup,preview(setup,data))
    calls=[]
    def lookup(query,response):
        calls.append(query.kind)
        return [dict(id=106,subtype=5,grade=90,name='样本',socket=False,green=False,holes=[],limit=6,amounts={L.VITAL:100})]
    monkeypatch.setattr(catalog,'lookup',lookup)
    request=dict(cycle=data['cycle'],version=1,online=True,refresh='ring1',force_item=True)
    v=preview(setup,request)
    assert calls==[8]
    save(setup,v)
    rows=json.loads(export(client)['tables']['loadouts'][0]['current'])
    assert rows['ring1']['facts'] and not rows['ring2']['facts']


def test_undo_invalid_previous(client,setup,tmp_path):
    from sqlalchemy.orm import Session
    save(setup,preview(setup,whole(setup)))
    with Session(client.app.state.engine) as db, db.begin():
        rec=db.get(L.Loadout,setup['character']['id'])
        rows=json.loads(rec.current)
        rows['hat']['fix']={'hole':'2'}
        rec.previous=L.pack(rows)
    before=export(client)['tables']['loadouts']
    result=client.post(outfit(setup)+'/undo',json=dict(version=1,request_id=str(uuid4())))
    assert result.status_code==409 and '帽子' in result.text
    assert export(client)['tables']['loadouts']==before

    with Session(client.app.state.engine) as db, db.begin():
        rec=db.get(L.Loadout,setup['character']['id'])
        rec.previous,rec.current=rec.current,rec.previous
    result=client.post(outfit(setup)+'/undo',json=dict(version=1,request_id=str(uuid4())))
    assert result.is_success
    restored=export(client)['tables']['loadouts'][0]
    assert restored['current']==before[0]['current'] and not restored['previous']
    from .test_data_management import review,apply
    doc=export(client)
    snapshot=client.post('/api/data/backups').json()
    raw=client.get('/api/data/backups/'+snapshot['name'],params={'expected':snapshot['revision']}).content
    from fastapi.testclient import TestClient
    from backend.main import create_app
    for kind in ('json','sqlite'):
        with TestClient(create_app(tmp_path/kind)) as dest:
            pre=review(dest,doc) if kind=='json' else dest.post('/api/data/restore-preview',content=raw).json()
            assert not pre['repairs'] and apply(dest,pre).is_success
            actual,=export(dest)['tables']['loadouts']
        assert actual['version']>restored['version']
        assert actual==dict(restored,version=actual['version'])


def test_rule_change_preserves_draft_and_rejects_stale_apply(client,setup):
    v=preview(setup,whole(setup))
    path='/api/cycles/'+setup['cycle']['id']+'/grade-rules'
    rule=dict(slot='weapon',item=101,grade=1500)
    for version in (0,1):
        assert client.put(path,json=dict(version=version,rules=[rule])).json()['version']==1
    body=dict(token=v['token'],grade_revision=v['grade_revision'],request_id=str(uuid4()),fixes={'hat':dict(base=123)})
    assert client.post(outfit(setup)+'/apply',json=body).status_code==409
    new=client.post(outfit(setup)+'/calculate',json=body).json()
    assert new['cells']['hat']['values']['基础']==123
    assert new['grade_revision']!=v['grade_revision']
    body.update(grade_revision=new['grade_revision'])
    assert client.post(outfit(setup)+'/apply',json=body).is_success


def test_quality_changes_require_confirmation():
    old=dict(subtype=1,quality_code=5,quality='orange')
    for fresh in (dict(subtype=1,quality_code=99),dict(subtype=1,quality_code=4,quality='normal')):
        result=L.facts_lib.combine(old,fresh)
        assert result.get('quality') is None and result['previous_quality']=='orange'
        assert result['quality_code']==fresh['quality_code']
    assert L.facts_lib.combine(result,fresh)['quality']=='normal'
    assert L.facts_lib.quality_pair(dict(old,quality_code=99)).get('quality') is None
