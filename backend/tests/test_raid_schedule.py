import json
from datetime import datetime
from copy import deepcopy

import pytest
from sqlalchemy.orm import Session

from backend import raid_cd as cd
from backend.models import Character
from .test_inventory import path


def config(client):
    return client.get('/api/raid-cd').json()


def custom(name='tz1', auto=True):
    return dict(name=name, days=[1, 5], time='09:35', visible=True, auto=auto)


def save(client, state, delete=None, status=200):
    rows = [{k:v for k,v in r.items() if k not in ('period','next')} for r in state['entries']]
    result = client.put('/api/raid-cd/entries', json=dict(expected_version=state['version'], entries=rows, delete_key=delete))
    assert result.status_code == status, result.text
    return result.json()


def tick(client, base, cid, item, version, status=200):
    result = client.put(f"{base}/characters/{cid}/raid-checks/{item['key']}",
                        json=dict(cleared=True, period=item['period'], expected_version=version))
    assert result.status_code == status, result.text
    return result.json()


def test_independent_hidden_schedules_and_clock(client, setup, monkeypatch):
    now = datetime.fromisoformat('2026-11-10T09:34:59+08:00')
    monkeypatch.setattr(cd,'utc_now',lambda:now)
    base = path(setup)
    cid = setup['character']['id']
    state = config(client)
    tick(client,base,cid,state['entries'][0],0)
    state['entries'].append(custom())
    state = save(client,state)
    state['entries'].append(custom('tz2',False))
    state = save(client,state)
    old = state['entries'][-1]
    for i in (3,4):
        tick(client,base,cid,state['entries'][i],i-2)
    state['entries'][3]['visible'] = False
    state = save(client,state)
    state = client.put('/api/raid-cd',json=dict(enabled=True,expected_version=state['version'])).json()
    assert state['entries'][3]['next']=='2026-11-10T01:35:00+00:00'
    assert not state['entries'][4]['next']
    def read():
        return client.get(base+'/raid-progress').json()['characters'][0]
    assert len(json.loads(read()['raid_extra']))==2
    now = datetime.fromisoformat('2026-11-10T09:35:00+08:00')
    role = read()
    assert role['raid_10'] and not role['raid_25yx']
    assert json.loads(role['raid_extra'])==[old['key']]
    tick(client,base,cid,old,role['raid_version'],409)
    state=config(client)
    state['entries'][3]['visible']=True
    state['entries'][4].update(name='挑战二',auto=True,time='09:36')
    state['entries'].reverse()
    state=save(client,state)
    assert json.loads(read()['raid_extra'])==[state['entries'][0]['key']]
    now = datetime.fromisoformat('2026-11-10T09:36:00+08:00')
    assert read()['raid_extra']=='[]'
    now = datetime.fromisoformat('2026-11-10T09:31:00+08:00')
    assert config(client)['clock_warning']
    save(client,state,status=409)


def test_delete_all_accounts_and_archived_and_recreate(client, setup):
    state=config(client)
    state['entries'].append(custom())
    state=save(client,state)
    item=state['entries'][-1]
    for aid,cid in [(setup['account']['id'],setup['character']['id']), (client.post('/api/accounts',json={'name':'另一个'}).json()['id'],None)]:
        base='/api/accounts/'+aid
        if not cid:
            cid=client.post(base+'/characters',json={'name':'另一个角色'}).json()['id']
        tick(client,base,cid,item,0)
        tick(client,base,cid,state['entries'][1],1)
    with Session(client.app.state.engine) as db:
        db.get(Character,cid).archived=True
        db.commit()
    state['entries'].pop()
    save(client,state,status=409)
    state=save(client,state,item['key'])
    with Session(client.app.state.engine) as db:
        assert all(c.raid_25pt and c.raid_extra=='[]' for c in db.query(Character))
    state['entries'].append(custom())
    state=save(client,state)
    assert state['entries'][-1]['key']!=item['key']
    while state['entries']:
        key=state['entries'].pop()['key']
        state=save(client,state,key)
    assert config(client)['entries']==[]


@pytest.mark.parametrize('patch',[{'time':'25:18'},{'days':[]},{'days':[1,1]},{'name':' 25PT '},{'name':' '}])
def test_invalid_schedule(client, patch):
    state=config(client)
    state['entries'].append(custom()|patch)
    save(client,state,status=422)
    assert config(client)['version']==state['version']


@pytest.mark.parametrize('use_sqlite',[False,True])
def test_archive_validation_and_restore(client,setup,use_sqlite):
    state=config(client)
    state['entries'].append(custom())
    state=save(client,state)
    tick(client,path(setup),setup['character']['id'],state['entries'][-1],0)
    data=client.get('/api/data/export').json()
    backup=client.post('/api/data/backups').json()['name'] if use_sqlite else None
    bad=deepcopy(data)
    bad['tables']['characters'][0]['raid_extra']='["unknown"]'
    assert client.post('/api/data/import-preview',json=bad).status_code>=400
    state=save(client,state,state['entries'].pop()['key'])
    preview=(client.post('/api/data/backups/'+backup+'/restore-preview') if backup else client.post('/api/data/import-preview',json=data)).json()
    result=client.post('/api/data/changes/'+preview['preview_id']+'/apply',json={'confirm_replace':True})
    assert result.status_code==200,result.text
    assert config(client)['entries'][-1]['name']=='tz1'
    assert json.loads(client.get(path(setup)+'/raid-progress').json()['characters'][0]['raid_extra'])


def test_upgrade_0014_preserves_progress(tmp_path):
    from alembic import command
    from alembic.config import Config
    from backend.database import ROOT, make_engine, migrate

    engine = make_engine(tmp_path)
    config = Config(str(ROOT / 'alembic.ini'))
    config.set_main_option('script_location', str(ROOT / 'backend' / 'migrations'))
    with engine.begin() as conn:
        config.attributes['connection'] = conn
        command.upgrade(config, '0014')
        conn.exec_driver_sql("INSERT INTO game_accounts(id,name,sort_order,archived,comparison_mode,version) VALUES ('a','A',0,0,'strict',0)")
        conn.exec_driver_sql("INSERT INTO characters(id,account_id,name,sort_order,archived,raid_10,raid_25yx,raid_version) VALUES ('c','a','C',0,1,1,1,7)")
    migrate(engine)
    migrate(engine)
    with Session(engine) as db:
        role=db.get(Character,'c')
        assert role.archived and role.raid_version==7 and role.raid_10 and role.raid_25yx
        assert not role.raid_25pt and role.raid_extra=='[]'
        assert [r['key'] for r in cd.raid_state(db)['entries']]==list(cd.ORIGINAL)
    engine.dispose()
