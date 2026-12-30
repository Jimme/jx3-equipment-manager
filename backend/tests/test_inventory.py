from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select

from backend.database import backup_database
from backend.main import create_app
from backend.models import EquipmentConfig, MutationReceipt
from .conftest import equipment_payload, equipment_url


def request_id():
    return str(uuid4())


def path(setup):
    return f"/api/accounts/{setup['account']['id']}"


def daily(client, setup):
    return client.get(path(setup) + '/daily').json()


def add(client, setup, target='warehouse', quantity=1, choices=None, **equipment):
    payload = {'request_id': request_id(), 'equipment': equipment_payload(setup, **equipment), 'quantity': quantity}
    if choices is not None:
        payload['choices'] = choices
    response = client.post(path(setup) + '/' + target, json=payload)
    assert response.status_code == 200, response.text
    return response.json(), payload


def equip_payload(setup, item, **changes):
    return {'request_id': request_id(), 'character_id': setup['character']['id'], 'slot': 'hat', 'expected_version': item['version'], 'expected_equipment_version': 0, **changes}


def test_add_merges_and_duplicate_request_does_not_add_twice(client, setup):
    item, body = add(client, setup, quantity=2)
    response = client.post(path(setup) + '/warehouse', json=body)
    assert response.json() == item
    assert daily(client, setup)['warehouse'][0]['quantity'] == 2
    body['quantity'] = 3
    assert client.post(path(setup) + '/warehouse', json=body).status_code == 409
    clone, _ = add(client, setup)
    assert clone['id'] == item['id']
    assert clone['quantity'] == 3
    assert daily(client, setup)['drops'] == []


def test_different_attachment_configs_do_not_merge(client, setup):
    first, _ = add(client, setup)
    second, _ = add(client, setup, choices={'enchant': {'state': 'none'}})
    third, _ = add(client, setup, choices={'enchant': {'state': 'configured', 'name': '测试附魔'}})
    assert len({first['id'], second['id'], third['id']}) == 3
    assert third['choices']['enchant']['constitution'] is None
    assert first['equipment']['base_constitution_override'] is None


def test_parallel_identical_add_replays_without_double_count(client, setup):
    payload = {'request_id': request_id(), 'equipment': equipment_payload(setup), 'quantity': 1}
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: client.post(path(setup) + '/warehouse', json=payload), range(2)))
    assert [r.status_code for r in responses] == [200, 200]
    assert responses[0].json() == responses[1].json()
    assert daily(client, setup)['warehouse'][0]['quantity'] == 1


@pytest.mark.parametrize('choice', [
    {'state': 'configured'}, {'state': 'unknown', 'constitution': 0}, {'state': 'none', 'name': '冲突'},
    {'state': 'configured', 'name': '测试', 'constitution': -1},
])
def test_invalid_attachment_choices_are_rejected(client, setup, choice):
    response = client.post(path(setup) + '/warehouse', json={'request_id': request_id(), 'quantity': 1, 'equipment': equipment_payload(setup), 'choices': {'enchant': choice}})
    assert response.status_code == 422
    assert daily(client, setup)['warehouse'] == []


def test_cross_account_all_inventory_paths_rejected(client, setup):
    item, _ = add(client, setup)
    note, _ = add(client, setup, target='drops')
    other = client.post('/api/accounts', json={'name': '其他账号'}).json()
    other_character = client.post(f"/api/accounts/{other['id']}/characters", json={'name': '其他角色'}).json()
    other_path = f"/api/accounts/{other['id']}"
    correction = {'request_id': request_id(), 'quantity': 0, 'expected_version': item['version']}
    assert client.post(other_path + f"/warehouse/{item['id']}/quantity", json=correction).status_code == 404
    assert client.post(other_path + f"/warehouse/{item['id']}/equip", json=equip_payload(setup, item, character_id=other_character['id'])).status_code in (404,405)
    assert client.post(path(setup) + f"/warehouse/{item['id']}/equip", json=equip_payload(setup, item, character_id=other_character['id'])).status_code in (404,405)
    assert client.post(other_path + f"/drops/{note['id']}/transfer", json={'request_id': request_id(), 'quantity': 1, 'expected_version': note['version']}).status_code == 404
    assert client.post(other_path + f"/drops/{note['id']}/quantity", json={'request_id': request_id(), 'quantity': 0, 'expected_version': note['version']}).status_code == 404
    assert client.get(other_path + '/daily').json()['warehouse'] == []
    assert client.get(other_path + '/history').json() == []


def test_drop_transfer_partial_full_and_replay(client, setup):
    stock, _ = add(client, setup, quantity=1)
    note, _ = add(client, setup, target='drops', quantity=3)
    assert daily(client, setup)['warehouse'][0]['quantity'] == 1
    body = {'request_id': request_id(), 'quantity': 2, 'expected_version': note['version']}
    url = path(setup) + f"/drops/{note['id']}/transfer"
    body['expected_stock'] = {k:stock[k] for k in ('id','version','quantity')}
    response = client.post(url, json=body)
    assert response.status_code == 200
    assert response.json()['warehouse_id'] == stock['id']
    assert client.post(url, json=body).json() == response.json()
    state = daily(client, setup)
    assert state['warehouse'][0]['quantity'] == 3
    assert state['drops'][0]['quantity'] == 1
    body = {'request_id': request_id(), 'quantity': 1, 'expected_version': state['drops'][0]['version'], 'expected_stock':{k:state['warehouse'][0][k] for k in ('id','version','quantity')}}
    assert client.post(url, json=body).status_code == 200
    assert client.post(url, json=body).status_code == 200
    assert daily(client, setup)['drops'] == []
    assert daily(client, setup)['warehouse'][0]['quantity'] == 4


def test_drop_oversized_transfer_does_not_create_stock(client, setup):
    note, _ = add(client, setup, target='drops')
    response = client.post(path(setup) + f"/drops/{note['id']}/transfer", json={'request_id': request_id(), 'quantity': 2, 'expected_version': note['version']})
    assert response.status_code == 409
    assert daily(client, setup)['warehouse'] == []
    assert daily(client, setup)['drops'][0]['quantity'] == 1


def test_clear_stale_memo_is_rejected_and_valid_clear_keeps_stock(client, setup):
    add(client, setup, quantity=2)
    add(client, setup, target='drops')
    old_version = daily(client, setup)['drop_version']
    add(client, setup, target='drops')
    url = path(setup) + '/drops/clear'
    assert client.post(url, json={'request_id': request_id(), 'expected_version': old_version}).status_code == 409
    body = {'request_id': request_id(), 'expected_version': daily(client, setup)['drop_version']}
    assert client.post(url, json=body).json()['cleared'] == 1
    assert client.post(url, json=body).json()['cleared'] == 1
    assert daily(client, setup)['warehouse'][0]['quantity'] == 2
    assert daily(client, setup)['drops'] == []


def test_concurrent_drop_transfer_only_once(client, setup):
    note, _ = add(client, setup, target='drops')
    def transfer(_):
        return client.post(path(setup) + f"/drops/{note['id']}/transfer", json={'request_id': request_id(), 'expected_version': note['version'], 'quantity': 1}).status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        codes = sorted(pool.map(transfer, range(2)))
    assert codes == [200, 404]
    assert daily(client, setup)['warehouse'][0]['quantity'] == 1
    assert daily(client, setup)['drops'] == []


def test_clearing_one_account_never_clears_another(client, setup):
    note, _ = add(client, setup, target='drops')
    other = client.post('/api/accounts', json={'name': '另一个团本账号'}).json()
    other_path = f"/api/accounts/{other['id']}"
    body = {'request_id': request_id(), 'quantity': 1, 'equipment': equipment_payload(setup)}
    assert client.post(other_path + '/drops', json=body).status_code == 200
    assert client.post(other_path + '/drops/clear', json={'request_id': request_id(), 'expected_version': 1}).status_code == 200
    assert daily(client, setup)['drops'][0]['id'] == note['id']


def test_quantity_corrections_are_versioned_and_audited(client, setup):
    item, _ = add(client, setup)
    url = path(setup) + f"/warehouse/{item['id']}/quantity"
    body = {'request_id': request_id(), 'expected_version': item['version'], 'quantity': 2}
    assert client.post(url, json=body).status_code == 200
    assert client.post(url, json={**body, 'request_id': request_id(), 'quantity': 0}).status_code == 409
    current = daily(client, setup)['warehouse'][0]
    assert client.post(url, json={'request_id': request_id(), 'expected_version': current['version'], 'quantity': 0}).status_code == 200
    assert daily(client, setup)['warehouse'] == []
    event = client.get(path(setup) + '/history').json()[0]
    assert event['title'] == '删除整组库存'
    assert '2 → 0 件' in event['summary'] and '帽子' in event['summary']


def test_inventory_backup_restore_preserves_receipts_and_unknowns(client, setup, tmp_path):
    stock, body = add(client, setup, choices={'enchant': {'state': 'configured', 'name': '仅记录名称'}})
    add(client, setup, target='drops', quantity=2)
    backup = backup_database(Path(client.app.state.engine.url.database))
    restored = tmp_path / 'restored'
    restored.mkdir()
    (restored / 'app.sqlite3').write_bytes(backup.read_bytes())
    with TestClient(create_app(restored)) as restored_client:
        state = daily(restored_client, setup)
        assert state['warehouse'][0]['choices']['enchant']['constitution'] is None
        assert state['drops'][0]['quantity'] == 2
        assert restored_client.post(path(setup) + '/warehouse', json=body).json() == stock
        assert daily(restored_client, setup)['warehouse'][0]['quantity'] == 1


def test_drop_merge_summary_and_transfer_receipt(client, setup):
    add(client, setup, target='drops', quantity=2)
    note, _ = add(client, setup, target='drops', quantity=3)
    root = path(setup)
    event = client.get(root + '/history').json()[0]
    assert '2 → 5 件' in event['summary'] and '帽子' in event['summary']
    url = root + '/drops/' + note['id'] + '/transfer'
    data = {'request_id': request_id(), 'quantity': 1, 'expected_version': note['version']}
    receipt = client.post(url, json=data).json()
    assert client.post(url, json=data).json() == receipt
    assert client.get(root + '/history').json()[0]['id'] == receipt['event_id']
    assert client.get(root + '/history/' + receipt['event_id'] + '/undo').is_success


def test_equivalent_grades():
    from backend.domain import ComparisonRules
    from types import SimpleNamespace
    rules=ComparisonRules(SimpleNamespace(grade_rules='[{"slot":"weapon","item":1,"grade":11},{"slot":"weapon","quality":"orange","grade":12}]'))
    e=dict(equipment_type='weapon',actual_grade=10,green_stats_ok=True,has_constitution_socket=True,socket_applicable=True)
    for facts,expected in [({},10),({'item':1},11),({'item':1,'quality':'orange'},11),({'quality':'orange'},12),({'item':2},None)]:
        rules.attach(e,facts)
        assert e['comparison_grade']==expected and e['actual_grade']==10
    assert rules.evaluate(e,11,'combined')['status']=='unset'
    assert rules.evaluate(e,9,'combined')['status']=='met'
    assert rules.evaluate(e,13,'combined')['status']=='gap'


def test_rule_memo_identity_and_partial_transfer(client,setup):
    cycle=setup['cycle']['id']
    url='/api/cycles/'+cycle+'/grade-rules'
    rules=[dict(slot='weapon',item=101,grade=1000),dict(slot='weapon',quality='orange',grade=1400)]
    assert client.put(url,json=dict(version=0,rules=rules)).is_success
    info=dict(equipment_type='weapon',pendant='{"item":101,"quality":"orange"}')
    stock,_=add(client,setup,**info)
    assert stock['equipment']['comparison_grade']==1000
    assert add(client,setup,equipment_type='weapon',pendant='{"quality":"orange"}')[0]['equipment']['comparison_grade']==1400
    assert add(client,setup,equipment_type='weapon')[0]['equipment']['comparison_grade']==1110
    note,_=add(client,setup,target='drops',quantity=3,**info)
    body=dict(request_id=request_id(),quantity=2,expected_version=note['version'],
              expected_stock={k:stock[k] for k in ('id','version','quantity')})
    assert client.post(path(setup)+f"/drops/{note['id']}/transfer",json=body).is_success
    assert client.put(url,json=dict(version=1,rules=rules[1:])).is_success
    state=daily(client,setup)
    assert len(state['warehouse'])==3 and state['drops'][0]['quantity']==1
    row=next(x for x in state['warehouse'] if x['id']==stock['id'])
    assert row['quantity']==3 and row['equipment']['comparison_grade']==1400
    assert row['equipment']['actual_grade']==1110
    assert client.post('/api/cycles',json={'name':'复制新周期','copy_id':cycle}).is_success
    assert all(x['equipment']['comparison_grade']==1110 for x in daily(client,setup)['warehouse'])
