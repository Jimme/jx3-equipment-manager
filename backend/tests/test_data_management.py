from .conftest import seed_worn, outfit, whole
import copy
import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import update
from sqlalchemy.orm import Session

from backend.data_management import fingerprint
from backend.main import create_app
from backend.models import DataChangePreview
from .conftest import equipment_payload, equipment_url


def export(client):
    response=client.get('/api/data/export')
    assert response.status_code==200
    return response.json()


def review(client, payload):
    response=client.post('/api/data/import-preview',content=json.dumps(payload,ensure_ascii=False).encode())
    assert response.status_code==200,response.text
    return response.json()


def apply(client, preview):
    return client.post('/api/data/changes/'+preview['preview_id']+'/apply',json={'confirm_replace':True})


def comparable(payload):
    tables=copy.deepcopy(payload['tables']);tables['audit_events']=[]
    for rows in tables.values():
        for row in rows:
            row.pop('version',None)
            row.pop('version_seed',None)
            row.pop('raid_version',None)
    return fingerprint(tables)



def test_empty_and_seeded_export_round_trip_preserves_null_and_zero(client,setup,tmp_path):
    seed_worn(client,setup)
    payload=export(client)
    assert payload['schema_revision']=='0017'
    assert 'cycle_change_previews' not in payload['tables'] and 'mutation_receipts' in payload['tables']
    assert json.loads(payload['tables']['loadouts'][0]['current'])['hat']['fix']['base']==0
    with TestClient(create_app(tmp_path/'destination')) as destination:
        preview=review(destination,payload)
        assert preview['before']['角色']==0 and preview['after']['角色']==1
        assert destination.get('/api/workspace').json()['accounts']==[]
        result=apply(destination,preview)
        assert result.status_code==200,result.text
        assert result.json()['backup']
        assert comparable(export(destination))==comparable(payload)
        assert destination.get(f"/api/accounts/{setup['account']['id']}/matrix").status_code==200
        assert destination.get(f"/api/accounts/{setup['account']['id']}/history").status_code==200
        again=apply(destination,preview)
        assert again.json()==result.json()
        assert len(destination.get('/api/data/backups').json())==1


def test_noop_does_not_backup_or_write_audit(client,setup):
    before=export(client)
    preview=review(client,before)
    assert preview['unchanged']
    assert apply(client,preview).json()=={'changed':False,'backup':None}
    assert export(client)['tables']==before['tables']
    assert client.get('/api/data/backups').json()==[]


def test_raid_checks_are_independent_and_round_trip(client, setup, tmp_path):
    account_id = setup['account']['id']
    character_id = setup['character']['id']
    base = f'/api/accounts/{account_id}/characters/{character_id}/raid-checks'
    assert client.put(base + '/25pt', json={'cleared': True}).json()['cleared'] is True
    assert client.put(base + '/10', json={'cleared': 'true'}).status_code == 422
    assert client.put(base + '/unknown', json={'cleared': True}).status_code == 422
    other = client.post('/api/accounts', json={'name': '另一个测试账号'}).json()['id']
    assert client.put(f'/api/accounts/{other}/characters/{character_id}/raid-checks/25yx',
                      json={'cleared': True}).status_code == 404
    payload = export(client)
    character = payload['tables']['characters'][0]
    assert (character['raid_10'], character['raid_25pt'], character['raid_25yx']) == (False, True, False)
    with TestClient(create_app(tmp_path / 'destination')) as destination:
        assert apply(destination, review(destination, payload)).status_code == 200
        restored = destination.get(f'/api/accounts/{account_id}/characters').json()[0]
        assert {k: v for k, v in restored.items() if k not in ('version', 'raid_version')} == {k: v for k, v in character.items() if k not in ('version', 'raid_version')}
        assert restored['raid_version'] > character['raid_version']


def test_stale_preview_and_expired_preview_do_not_overwrite(client,setup):
    payload=export(client);payload['tables']['game_accounts'][0]['name']='文件里的账号'
    preview=review(client,payload)
    client.put(f"/api/accounts/{setup['account']['id']}/preferences",json={'target_grade':1200,'comparison_mode':'strict'})
    before=comparable(export(client))
    assert apply(client,preview).status_code==409
    assert comparable(export(client))==before
    newer=review(client,payload)
    with Session(client.app.state.engine) as session:
        session.execute(update(DataChangePreview).where(DataChangePreview.id==newer['preview_id']).values(created_at=(datetime.now(timezone.utc)-timedelta(minutes=31)).isoformat()));session.commit()
    assert apply(client,newer).status_code==409


@pytest.mark.parametrize('mutation',[
    lambda p:p['tables'].pop('characters'),
    lambda p:p['tables'].pop('loadouts'),
    lambda p:p['tables'].pop('buff_rules'),
    lambda p:p.update(schema_revision='0005'),
    lambda p:p['tables']['game_accounts'].append(p['tables']['game_accounts'][0]),
    lambda p:p['tables']['characters'][0].update(account_id='missing'),
    lambda p:p['tables']['equipment_cycles'][0].update(version=-1),
    lambda p:p['tables']['characters'][0].update(archived='false'),
    lambda p:p['tables']['equipment_cycles'][0].update(archived=True),
    lambda p:p['tables']['game_accounts'][0].update(extra='unknown'),
    lambda p:p['tables']['audit_events'][0].update(snapshots='[]'),
])
def test_invalid_json_rejected_without_partial_changes(client,setup,mutation):
    payload=export(client);before=comparable(payload)
    mutation(payload)
    response=client.post('/api/data/import-preview',content=json.dumps(payload).encode())
    assert response.status_code==422,response.text
    assert comparable(export(client))==before
    assert client.get('/api/data/backups').json()==[]


@pytest.mark.parametrize('raw',[b'',b'{}',b'{"format":1,"format":2}',b'{"x":NaN}',b'not json',b'\xff\xfe'])
def test_malformed_json_rejected(client,raw):
    assert client.post('/api/data/import-preview',content=raw).status_code==422


def test_backup_download_upload_restore_and_pre_restore_backup(client,setup):
    seed_worn(client,setup)
    original=export(client)
    backup=client.post('/api/data/backups').json()['name']
    raw=client.get('/api/data/backups/'+backup).content
    assert raw.startswith(b'SQLite format 3\x00')
    client.post('/api/accounts',json={'name':'之后新增'})
    preview=client.post('/api/data/restore-preview',content=raw)
    assert preview.status_code==200,preview.text
    assert preview.json()['before']['游戏账号']==2 and preview.json()['after']['游戏账号']==1
    result=apply(client,preview.json())
    assert result.status_code==200,result.text
    assert comparable(export(client))==comparable(original)
    prior=client.get('/api/data/backups/'+result.json()['backup']).content
    with open(client.app.state.engine.url.database+'.verify.sqlite3','wb') as file:file.write(prior)
    with sqlite3.connect(client.app.state.engine.url.database+'.verify.sqlite3') as connection:
        assert connection.execute('SELECT count(*) FROM game_accounts').fetchone()[0]==2
    assert client.post('/api/data/backups/'+backup+'/restore-preview').status_code==200


def test_delete_backup_only_removes_selected_snapshot(client, setup, tmp_path):
    names = [client.post('/api/data/backups').json()['name'] for _ in range(2)]
    workspace = client.get('/api/workspace').json()
    assert client.delete('/api/data/backups/%2e%2e%5capp.sqlite3').status_code == 404
    path = f'/api/data/backups/{names[0]}'
    assert client.delete(path,params={'expected':next(x['revision'] for x in client.get('/api/data/backups').json() if x['name']==names[0])}).json() == {'name': names[0]}
    assert client.delete(path).status_code == 404
    assert client.get(path).status_code == 404
    assert client.post(path + '/restore-preview').status_code == 404
    assert [item['name'] for item in client.get('/api/data/backups').json()] == [names[1]]
    assert client.get('/api/workspace').json() == workspace
    assert (tmp_path / 'app.sqlite3').is_file()


def test_old_and_malformed_sqlite_backups_rejected(client,setup,tmp_path):
    for raw in [b'',b'not sqlite',b'SQLite format 3\x00' + b'bad data']:
        assert client.post('/api/data/restore-preview',content=raw).status_code==422
    path=tmp_path/'old.sqlite3'
    with sqlite3.connect(path) as connection:
        connection.execute('create table alembic_version (version_num text)');connection.execute("insert into alembic_version values ('0005')")
    response=client.post('/api/data/restore-preview',content=path.read_bytes())
    assert response.status_code==422 and '版本' in response.json()['detail']


def test_require_confirmation_and_sanitize_backup_paths(client,setup):
    preview=review(client,export(client))
    assert client.post('/api/data/changes/'+preview['preview_id']+'/apply',json={'confirm_replace':False}).status_code==422
    assert client.get('/api/data/backups/not_a_file.sqlite3').status_code==404
    assert client.post('/api/data/backups/not_a_file.sqlite3/restore-preview').status_code==404
    assert client.get('/api/data/backups/%2e%2e%5capp.sqlite3').status_code==404


def test_atomic_rollback_after_database_write_failure(client,setup,monkeypatch):
    payload=export(client);before=comparable(payload)
    payload['tables']['game_accounts'][0]['name']='替换后'
    preview=review(client,payload)
    from backend import data_management
    fill=data_management.fill_tables
    def fail(session,tables):
        fill(session,tables)
        raise RuntimeError('simulated failure')
    monkeypatch.setattr(data_management,'fill_tables',fail)
    with pytest.raises(RuntimeError,match='simulated'):
        apply(client,preview)
    assert comparable(export(client))==before
    assert len(client.get('/api/data/backups').json())==1


def test_backup_failure_prevents_any_workspace_change(client,setup,monkeypatch):
    payload=export(client);before=comparable(payload);payload['tables']['game_accounts'][0]['name']='替换后'
    preview=review(client,payload)
    def fail(*args):raise OSError('disk full')
    monkeypatch.setattr('backend.data_management.backup_database',fail)
    result=apply(client,preview)
    assert result.status_code==503
    assert comparable(export(client))==before


def test_concurrent_imports_do_not_both_replace(client,setup):
    payload=export(client);payload['tables']['game_accounts'][0]['name']='替换后'
    previews=[review(client,payload),review(client,payload)]
    with ThreadPoolExecutor(max_workers=2) as pool:
        statuses=list(pool.map(lambda p:apply(client,p).status_code,previews))
    assert 200 in statuses and any(s in (404,409) for s in statuses)


def test_copied_cycle_self_reference_order_restores(client,setup):
    assert client.post('/api/cycles',json={'name':'复制周期','copy_id':setup['cycle']['id']}).status_code==201
    payload=export(client)
    payload['tables']['equipment_cycles'].reverse()
    assert review(client,payload)['unchanged']


def test_restore_rebases_versions_to_reject_open_old_equipment_form(client,setup):
    seed_worn(client,setup)
    payload=export(client)
    payload['tables']['game_accounts'][0]['name']='文件里的账号'
    result=apply(client,review(client,payload))
    assert result.status_code==200,result.text
    assert client.post(outfit(setup)+'/preview',json=whole(setup,1)).status_code==409


def test_stream_upload_limit_stops_preview(client,monkeypatch):
    monkeypatch.setattr('backend.data_management.MAX_BYTES',8)
    assert client.post('/api/data/import-preview',content=b'123456789').status_code==413

def test_failed_backup_leaves_no_false_snapshot_and_success_closes_file_handles(tmp_path):
    from backend.database import backup_database
    bad=tmp_path/'bad.sqlite3';bad.write_bytes(b'not sqlite')
    with pytest.raises(sqlite3.DatabaseError):backup_database(bad)
    assert list((tmp_path/'backups').glob('*.sqlite3'))==[]
    good=tmp_path/'good.sqlite3'
    connection=sqlite3.connect(good);connection.execute('create table test (id integer)');connection.close()
    result=backup_database(good)
    renamed=result.with_name('renamed.sqlite3')
    result.rename(renamed)
    assert renamed.is_file() # Windows rejects this if the backup target remains open.

def test_backup_omits_pending_upload_payload_without_touching_live_preview(client,setup,tmp_path):
    payload=export(client);payload['tables']['game_accounts'][0]['name']='替换后'
    preview=review(client,payload)
    name=client.post('/api/data/backups').json()['name']
    path=tmp_path/'inspect.sqlite3';path.write_bytes(client.get('/api/data/backups/'+name).content)
    connection=sqlite3.connect(path)
    try:
        assert connection.execute('SELECT count(*) FROM data_change_previews').fetchone()[0]==0
        assert connection.execute('SELECT count(*) FROM game_accounts').fetchone()[0]==1
        assert connection.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
    finally:connection.close()
    assert apply(client,preview).status_code==200


def test_empty_restore_keeps_monotonic_version_generation(client,setup,tmp_path):
    seed_worn(client,setup)
    original=export(client)
    with TestClient(create_app(tmp_path/'empty')) as empty:
        empty_payload=export(empty)
    assert apply(client,review(client,empty_payload)).status_code==200
    generation=export(client)['tables']['workspace_settings'][0]['version_seed']
    assert generation>0
    assert apply(client,review(client,original)).status_code==200
    assert export(client)['tables']['workspace_settings'][0]['version_seed']>generation
    assert client.post(outfit(setup)+'/preview',json=whole(setup,1)).status_code==409


def test_delayed_inventory_retry_after_restore_cannot_duplicate_rolled_back_add(client,setup):
    original=export(client)
    body={'request_id':'operation-after-snapshot','equipment':equipment_payload(setup),'quantity':1}
    url=f"/api/accounts/{setup['account']['id']}/warehouse"
    assert client.post(url,json=body).status_code==200
    assert apply(client,review(client,original)).status_code==200
    retry=client.post(url,json=body)
    assert retry.status_code==409 and '旧请求' in retry.json()['detail']
    assert client.get(f"/api/accounts/{setup['account']['id']}/daily").json()['warehouse']==[]
    body['request_id']='new-operation-after-reload'
    assert client.post(url,json=body).json()['quantity']==1
    # Tombstones are a valid part of a later JSON export/restore.
    assert review(client,export(client))['unchanged']


def test_json_round_trip_retains_receipts_for_already_included_inventory(client,setup,tmp_path):
    body={'request_id':'included-operation','equipment':equipment_payload(setup),'quantity':1}
    url=f"/api/accounts/{setup['account']['id']}/warehouse"
    original=client.post(url,json=body).json()
    payload=export(client)
    with TestClient(create_app(tmp_path/'destination')) as destination:
        assert apply(destination,review(destination,payload)).status_code==200
        replay=destination.post(url,json=body)
        assert replay.status_code==200 and replay.json()==original
        assert destination.get(f"/api/accounts/{setup['account']['id']}/daily").json()['warehouse'][0]['quantity']==1

def test_backup_listing_tolerates_a_file_being_moved(client,monkeypatch):
    from pathlib import Path
    name=client.post('/api/data/backups').json()['name']
    original=Path.stat
    def missing(path,*args,**kwargs):
        if path.name==name:raise FileNotFoundError('moved during scan')
        return original(path,*args,**kwargs)
    monkeypatch.setattr(Path,'stat',missing)
    response=client.get('/api/data/backups')
    assert response.status_code==200 and response.json()==[]


def test_preview_status_only_reads_result(client):
    document = export(client)
    client.post('/api/accounts', json={'name': '新增账号'})
    preview = review(client, document)
    url = '/api/data/changes/' + preview['preview_id'] + '/status'
    before = export(client)
    assert client.get(url).json() == {'applied': False}
    assert export(client)['tables'] == before['tables']
    assert apply(client, preview).is_success
    assert client.get(url).json() == {'applied': True}


def test_reconcile_rejects_late_restore(client,setup):
    payload=export(client)
    payload['tables']['game_accounts'][0]['name']='延迟'
    plan=review(client,payload)
    url='/api/data/changes/'+plan['preview_id']+'/resolve'
    assert client.post(url).json()=={'state':'cancelled'}
    assert apply(client,plan).status_code==404
    assert client.post(url).json()=={'state':'expired'}
    plan=review(client,payload)
    assert apply(client,plan).status_code==200
    assert client.post('/api/data/changes/'+plan['preview_id']+'/resolve').json()=={'state':'applied'}


def test_legacy_json_and_pendant_restore(client,setup):
    url='/api/accounts/'+setup['account']['id']+'/warehouse'
    body=dict(request_id='pendant-add-1',equipment=equipment_payload(setup,equipment_type='pendant'),quantity=1)
    assert client.post(url,json=body).is_success
    old=export(client)
    old['schema_revision']='0015'
    for c in old['tables']['equipment_cycles']:
        c.pop('grade_rules')
    for e in old['tables']['equipment_templates']:
        e.pop('pendant')
    assert review(client,old)['unchanged']
    body['request_id']='pendant-add-2'
    body['equipment']['pendant']=json.dumps(dict(quality='orange',confirmed=True,limit=6))
    assert client.post(url,json=body).is_success
    data=export(client)
    assert len(data['tables']['warehouse_stacks'])==2
    assert review(client,data)['unchanged']
    body['request_id']='pendant-add-3'
    body['equipment']['pendant']='{"level":8,"gain":10,"limit":6}'
    assert client.post(url,json=body).status_code==422


def test_upgrade_0015_database_and_restore_old_file(tmp_path):
    folder=tmp_path/'upgrade'
    with TestClient(create_app(folder)) as c:
        aid=c.post('/api/accounts',json={'name':'保留记录'}).json()['id']
    path=folder/'app.sqlite3'
    with sqlite3.connect(path) as db:
        db.execute('ALTER TABLE equipment_cycles DROP COLUMN grade_rules')
        db.execute('ALTER TABLE equipment_templates DROP COLUMN pendant')
        db.execute("UPDATE alembic_version SET version_num='0015'")
    db.close()
    old=path.read_bytes()
    with TestClient(create_app(folder)) as c:
        assert c.get('/api/workspace').json()['accounts'][0]['id']==aid
        assert export(c)['schema_revision']=='0017'
        r=c.post('/api/data/restore-preview',content=old)
        assert r.is_success,r.text
        assert r.json()['unchanged']


def test_replaced_snapshot_cannot_be_deleted_or_repreviewed(client,tmp_path):
    name=client.post('/api/data/backups').json()['name']
    version=client.get('/api/data/backups').json()[0]['revision']
    file=tmp_path/'backups'/name
    other=file.with_suffix('.tmp')
    other.write_bytes(file.read_bytes())
    other.replace(file)
    path='/api/data/backups/'+name
    assert client.delete(path).status_code==409
    assert client.get(path,params={'expected':version}).status_code==409
    assert client.delete(path,params={'expected':version}).status_code==409
    assert client.post(path+'/restore-preview',params={'expected':version}).status_code==409
    assert file.is_file()


def test_grade_rules_backup_round_trip(client,setup):
    path='/api/cycles/'+setup['cycle']['id']+'/grade-rules'
    rules=[dict(slot='weapon',item=123,grade=105),dict(slot='pendant',quality='orange',grade=120)]
    assert client.put(path,json=dict(version=0,rules=rules)).is_success
    data=export(client)
    assert review(client,data)['unchanged']
    name=client.post('/api/data/backups').json()['name']
    raw=client.get('/api/data/backups/'+name).content
    assert client.put(path,json=dict(version=1,rules=[])).is_success
    plan=client.post('/api/data/restore-preview',content=raw)
    assert plan.is_success and apply(client,plan.json()).is_success
    row=export(client)['tables']['equipment_cycles'][0]
    assert json.loads(row['grade_rules'])==rules
    data['tables']['equipment_cycles'][0]['grade_rules']=json.dumps([dict(rules[1],item=None,grade=110)])
    plan=review(client,data)
    assert plan['rule_changes'][0]['rows']==[dict(slot='weapon',item=123,before=105,after=None),
                                            dict(slot='pendant',item=None,before=120,after=110)]
    assert apply(client,plan).is_success
    assert json.loads(export(client)['tables']['equipment_cycles'][0]['grade_rules'])==[dict(rules[1],grade=110)]
    data['tables']['equipment_cycles'][0]['grade_rules']=json.dumps(rules*2)
    assert client.post('/api/data/import-preview',json=data).status_code>=400


def test_0016_upgrade_rules_empty_and_original_restore(tmp_path):
    folder=tmp_path/'old'
    with TestClient(create_app(folder)) as c:
        c.post('/api/cycles',json={'name':'原周期'})
    path=folder/'app.sqlite3'
    with sqlite3.connect(path) as db:
        db.execute('ALTER TABLE equipment_cycles DROP COLUMN grade_rules')
        db.execute("UPDATE alembic_version SET version_num='0016'")
    db.close()
    old=path.read_bytes()
    with TestClient(create_app(folder)) as c:
        assert export(c)['tables']['equipment_cycles'][0]['grade_rules']=='[]'
        assert c.post('/api/data/restore-preview',content=old).json()['unchanged']
