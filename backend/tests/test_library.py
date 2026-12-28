import json
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy.orm import Session

from backend import catalog, library, loadouts
from backend.models import LocalFact
from .conftest import outfit, whole
from .test_data_management import export
from .test_loadouts import preview, save


def gear(idx):
    return dict(id=idx, name=str(idx), grade=1, socket=False, green=False,
                holes=[], limit=6, amounts={loadouts.VITAL:0},
                subtype=[0,1,2,3,4,5,5,6,7,8,9,10][idx-101])


@pytest.fixture
def online(monkeypatch):
    monkeypatch.setenv('JX3_CATALOG_ENABLED','1')
    monkeypatch.setenv('JX3_PERSONAL_LIBRARY','1')
    calls=[]
    def lookup(q,r):
        calls.append((q.kind,sorted(q.ids)))
        return [gear(i) for i in reversed(q.ids)]
    monkeypatch.setattr(catalog,'lookup',lookup)
    return calls


def test_cache_only_no_business_write_or_backup(client,setup,online,monkeypatch):
    monkeypatch.setenv('JX3_PERSONAL_LIBRARY','0')
    first=preview(setup,dict(whole(setup),online=True))
    assert not first['enabled'] and not first['saveable']
    save(setup,first)
    monkeypatch.setenv('JX3_PERSONAL_LIBRARY','1')
    original=export(client)['tables']
    backups=client.get('/api/data/backups').json()
    data=preview(setup,dict(whole(setup,1),online=True))
    assert data['saveable']==12 and data['changed']==[]
    assert client.get('/api/library').json()['data']==[]
    body=dict(token=data['token'],request_id=str(uuid4()),cache_only=True)
    for expected in [12,12]:
        assert client.post(outfit(setup)+'/apply',json=body).json()==dict(changed=False,saved=expected)
    after=export(client)['tables']
    assert len(after.pop('creation_receipts'))==len(original.pop('creation_receipts'))+1
    assert original==after
    assert client.get('/api/receipts/'+body['request_id']).json()['status']=='saved'
    assert backups==client.get('/api/data/backups').json()
    for net in [False,True]:
        v=preview(setup,dict(whole(setup,1),online=net))
        assert v['hits']==12 and not v['requests'] and not v['unresolved']
    assert len(online)==6
    changed=whole(setup,1)
    changed['items'][0]['nStrengthLevel']=3
    assert not preview(setup,dict(changed,online=True))['requests']
    assert client.delete('/api/library/all',params={'expected':client.get('/api/library').json()['revision']}).is_success
    assert client.post(outfit(setup)+'/apply',json=body).json()==dict(changed=False,saved=12)
    assert not client.get('/api/library').json()['data']


def test_partial_cache_and_repair(client,setup,online):
    save(setup,preview(setup,dict(whole(setup),online=True)))
    code=library.key(7,104)
    with Session(client.app.state.engine) as db:
        db.get(LocalFact,code).value=json.dumps(dict(gear(104),green=None))
        db.commit()
    online.clear()
    offline=preview(setup,whole(setup,1))
    assert offline['hits']==11 and offline['unresolved']==1
    assert not online and not offline['changed']
    v=preview(setup,dict(whole(setup,1),online=True))
    assert online==[(7,[104])] and v['saveable']==1
    assert v['requests']==v['lookups']==1
    assert not v['changed']


def test_reject_wrong_slot_and_preserve_existing(client,setup,online,monkeypatch):
    save(setup,preview(setup,dict(whole(setup),online=True)))
    code=library.key(7,104)
    monkeypatch.setattr(catalog,'lookup',lambda q,r:[dict(gear(104),subtype=2)])
    assert client.post('/api/library/'+code+'/refresh').status_code==409
    assert preview(setup,whole(setup,1))['hits']==12
    with Session(client.app.state.engine) as db:
        db.get(LocalFact,code).value=json.dumps(dict(gear(104),subtype=2))
        db.commit()
    v=preview(setup,dict(whole(setup,1),online=True))
    assert not v['changed'] and not v['saveable'] and v['hits']==11
    assert v['warnings'] and v['unresolved']==1


def test_negative_cache_and_force(monkeypatch):
    calls=[]
    def absent(q,r):
        calls.append(q.kind)
        return []
    monkeypatch.setattr(catalog,'lookup',absent)
    pool=library.Queries()
    codes={library.key(7,104)}
    pool.fetch(codes,0)
    assert pool.fetch(codes,0)[2]['cooling']==1 and len(calls)==1
    pool.fetch(codes,0,force=True)
    assert len(calls)==2
    pool.retry[(0,next(iter(codes)))]=0
    pool.fetch(codes,0)
    assert len(calls)==3


@pytest.mark.parametrize('status',[403,429,502])
def test_failure_does_not_mean_not_found(monkeypatch,status):
    def fail(q,r):
        raise HTTPException(status,'unavailable')
    monkeypatch.setattr(catalog,'lookup',fail)
    pool=library.Queries()
    result,warnings,stats=pool.fetch({'std1:7:104','std1:8:105'},0)
    assert not result and warnings and not pool.retry
    assert stats['requests']==(2 if status==502 else 1)


def test_concurrent_one_network_call(monkeypatch):
    pool=library.Queries()
    entered,release=Event(),Event()
    def lookup(q,r):
        entered.set()
        assert release.wait(5)
        return [gear(104)]
    monkeypatch.setattr(catalog,'lookup',lookup)
    keys={'std1:7:104'}
    with ThreadPoolExecutor(2) as workers:
        first=workers.submit(pool.fetch,keys,0)
        assert entered.wait(5)
        pending=pool.pending[(0,'std1:7:104')]
        original=pending.result
        def wait_for_answer():
            release.set()
            return original()
        monkeypatch.setattr(pending,'result',wait_for_answer)
        second=workers.submit(pool.fetch,keys,0)
        assert first.result()[0]==second.result()[0]
        assert second.result()[2]['shared']==1 and not second.result()[2]['requests']
    assert not pool.pending


def test_clear_while_lookup_in_flight(client,setup,online,monkeypatch):
    entered,release=Event(),Event()
    def lookup(q,r):
        entered.set()
        assert release.wait(5)
        return [gear(i) for i in q.ids]
    monkeypatch.setattr(catalog,'lookup',lookup)
    with ThreadPoolExecutor(1) as workers:
        job=workers.submit(client.post,outfit(setup)+'/preview',json=dict(whole(setup),online=True))
        assert entered.wait(5)
        assert client.delete('/api/library/all',params={'expected':client.get('/api/library').json()['revision']}).is_success
        release.set()
        assert job.result().status_code==409
    assert not client.get('/api/library').json()['data']


def test_partial_response_preserves_hole_order_and_known_zero():
    original=dict(gear(104),socket=True,holes=['',loadouts.VITAL])
    partial=dict(gear(104),holes=None,socket=None,amounts={})
    merged=library.combine(original,partial)
    assert merged==original and not library.missing(merged)
    assert library.combine(original,dict(partial,grade=5))==original


def test_refresh_only_updates_library(client,setup,online,monkeypatch):
    save(setup,preview(setup,dict(whole(setup),online=True)))
    doc=export(client)['tables']
    def refresh(q,r):
        assert q.ids==[104] and q.kind==7
        return [dict(gear(104),name='已更新')]
    monkeypatch.setattr(catalog,'lookup',refresh)
    assert client.post('/api/library/std1:7:104/refresh').is_success
    assert export(client)['tables']==doc
    v=preview(setup,whole(setup,1))
    assert v['changed']==['hat'] and v['cells']['hat']['equipment']['name']=='已更新'


def test_refresh_feedback_and_changed_identity(client,setup,online,monkeypatch):
    save(setup,preview(setup,dict(whole(setup),online=True)))
    body=dict(version=1,cycle=setup['cycle']['id'],online=True,refresh='hat',force_item=True,expected_item=104)
    assert preview(setup,body)['refresh_note']=='联网核实未变化'
    monkeypatch.setattr(catalog,'lookup',lambda q,r:[])
    assert '沿用原资料' in preview(setup,body)['refresh_note']
    assert client.post(outfit(setup)+'/preview',json=dict(body,expected_item=999)).status_code==409


def test_stale_clear(client,setup,online):
    first=client.get('/api/library').json()['revision']
    save(setup,preview(setup,dict(whole(setup),online=True)))
    assert client.delete('/api/library/all',params={'expected':first}).status_code==409
    row=client.get('/api/library').json()['data'][0]
    path='/api/library/'+row['key']
    assert client.delete(path).status_code==409
    assert client.delete(path,params={'expected':row['revision']}).is_success
    assert client.delete(path,params={'expected':row['revision']}).status_code==409


def test_repreview_reuses_only_same_scope(client,setup,online):
    save(setup,preview(setup,dict(whole(setup),online=True)))
    body=dict(version=1,cycle=setup['cycle']['id'],online=True,refresh='hat',force_item=True,expected_item=104)
    before=preview(setup,body)
    sent=len(online)
    body['reuse_token']=before['token']
    after=preview(setup,body)
    assert after['requests']==0 and '未再次联网' in after['refresh_note']
    body.update(refresh='chest',expected_item=103)
    assert client.post(outfit(setup)+'/preview',json=body).status_code==410
    assert len(online)==sent

def test_retry_only_unresolved_keeps_success(client,setup,online,monkeypatch):
    calls=[]
    def lookup(q,r):
        calls.extend(q.ids)
        return [gear(104)] if 104 in q.ids and calls.count(104)==1 else []
    monkeypatch.setattr(catalog,'lookup',lookup)
    body=dict(whole(setup),online=True)
    first=preview(setup,body)
    assert first['unresolved']==11
    calls.clear()
    second=preview(setup,dict(body,retry_token=first['token']))
    assert sorted(calls)==[i for i in range(101,113) if i!=104]
    assert second['reused']==1 and second['unresolved']==11 and second['saveable']==1
    assert second['cells']['hat']['equipment']['actual_grade']==1
    body['items'][0]['dwTabIndex']=500
    assert client.post(outfit(setup)+'/preview',json=dict(body,retry_token=second['token'])).status_code==410
    assert len(calls)==11
    save(setup,second)
    assert len(client.get('/api/library').json()['data'])==1
    assert preview(setup,dict(version=1,cycle=body['cycle']))['cells']['hat']['equipment']['actual_grade']==1
