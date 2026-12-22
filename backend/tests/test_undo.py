import pytest

from .conftest import equipment_payload, equipment_url
from .test_inventory import add, daily, equip_payload, path, request_id
from .test_release_0_1_10 import apply, manual, preview


def post(client, url, **values):
    result = client.post(url, json=dict(request_id=request_id(), **values))
    assert result.status_code == 200, result.text
    return result.json()


def plan(client, setup):
    event = client.get(path(setup) + '/history').json()[0]
    assert event['undoable']
    url = path(setup) + '/history/' + event['id'] + '/undo'
    response = client.get(url)
    assert response.status_code == 200, response.text
    assert response.json()['changes']
    return url, dict(request_id=request_id(), token=response.json()['token'])


def undo(client, setup):
    url, body = plan(client, setup)
    result = client.post(url, json=body)
    assert result.status_code == 200, result.text
    assert client.post(url, json=body).json() == result.json()
    assert client.post(url, json={**body, 'request_id': request_id()}).status_code == 409
    assert client.get(path(setup) + '/history').json()[1]['undone']


@pytest.mark.parametrize('target', ['warehouse', 'drops'])
@pytest.mark.parametrize('remaining', [0, 2, None])
def test_delete_and_clear(client, setup, target, remaining):
    item, _ = add(client, setup, target, quantity=3, note='保留')
    prefix = path(setup) + '/' + target
    if remaining is None:
        fields = ({'versions': {item['id']: item['version']}} if target == 'warehouse'
                  else {'expected_version': daily(client, setup)['drop_version']})
        post(client, prefix + '/clear', **fields)
    else:
        post(client, prefix + '/' + item['id'] + '/quantity', quantity=remaining, expected_version=item['version'])
    undo(client, setup)
    row, = daily(client, setup)[target]
    assert row['quantity'] == 3 and row['config_id'] == item['config_id']
    assert row['version'] > item['version']


@pytest.mark.parametrize('amount', [1, 3, None])
def test_transfer(client, setup, amount):
    item, _ = add(client, setup, 'drops', 3)
    add(client, setup, quantity=2)
    if amount:
        post(client, path(setup) + '/drops/' + item['id'] + '/transfer',
             expected_version=item['version'], quantity=amount)
    else:
        other, _ = add(client, setup, 'drops', 4, actual_grade=900)
        post(client, path(setup) + '/drops/batch-transfer',
             rows=[dict(id=i['id'], expected_version=i['version']) for i in (item, other)])
    undo(client, setup)
    result = daily(client, setup)
    assert sum(x['quantity'] for x in result['drops']) == (3 if amount else 7)
    assert [x['quantity'] for x in result['warehouse']] == [2]


def cells(client, setup):
    return client.get(path(setup) + '/matrix').json()['cells'][setup['character']['id']]


@pytest.mark.parametrize('kind', ['clear', 'equip', 'batch'])
def test_worn(client, setup, kind):
    data = dict(expected_version=0, equipment=equipment_payload(setup, note='旧件'),
                choices={'enchant': {'state': 'configured', 'name': '原附魔'}})
    assert client.put(equipment_url(setup), json=data).is_success
    before = cells(client, setup)['hat']
    if kind == 'clear':
        assert client.delete(equipment_url(setup) + '?expected_version=1').is_success
    elif kind == 'equip':
        item, _ = add(client, setup, actual_grade=1200)
        url = path(setup) + '/warehouse/' + item['id'] + '/equip'
        assert client.post(url, json=equip_payload(setup, item, expected_equipment_version=1)).is_success
    else:
        rows = [{**manual(setup, actual_grade=1234), 'expected_version': 1}, manual(setup, 'belt')]
        assert apply(client, setup, preview(client, setup, rows)).is_success
    undo(client, setup)
    result = cells(client, setup)
    assert result['hat']['choices'] == before['choices']
    assert result['hat']['equipment'] == before['equipment']
    assert result['belt']['equipment'] is None
    if kind == 'equip':
        assert daily(client, setup)['warehouse'][0]['quantity'] == 1


def test_no_partial_or_foreign_restore(client, setup):
    item, _ = add(client, setup, 'drops', 2)
    post(client, path(setup) + '/drops/' + item['id'] + '/transfer', expected_version=item['version'], quantity=2)
    url, body = plan(client, setup)
    other = client.post('/api/accounts', json={'name': '另一账号'}).json()
    foreign = url.replace(setup['account']['id'], other['id'])
    assert client.post(foreign, json=body).status_code == 404
    assert client.post(url, json={**body, 'token': 'invalid'}).status_code == 409
    add(client, setup, quantity=1)
    assert client.post(url, json=body).status_code == 409
    result = daily(client, setup)
    assert not result['drops'] and result['warehouse'][0]['quantity'] == 3


def test_mixed_batch_stock_and_unchanged_rows(client, setup):
    item, _ = add(client, setup, quantity=3, equipment_type='ring', has_constitution_socket=False)
    rows = [dict(slot=slot, action='warehouse', expected_version=0, warehouse_id=item['id'],
                 expected_stock_version=item['version']) for slot in ['ring1', 'ring2']]
    rows.append(manual(setup))
    assert apply(client, setup, preview(client, setup, rows)).is_success
    assert daily(client, setup)['warehouse'][0]['quantity'] == 1
    undo(client, setup)
    assert daily(client, setup)['warehouse'][0]['quantity'] == 3
    assert all(not c['equipment'] for c in cells(client, setup).values())


def test_new_worn_blocks_whole_import_undo(client, setup):
    rows = [manual(setup), manual(setup, 'belt')]
    assert apply(client, setup, preview(client, setup, rows)).is_success
    url, body = plan(client, setup)
    assert client.delete(equipment_url(setup, 'belt')+'?expected_version=1').is_success
    assert client.post(url, json=body).status_code == 409
    assert cells(client, setup)['hat']['version'] == 1


def test_delete_then_refill_never_duplicates(client, setup):
    item, _ = add(client, setup, 'drops', 3)
    post(client, path(setup) + '/drops/' + item['id'] + '/quantity',
         expected_version=item['version'], quantity=0)
    url, body = plan(client, setup)
    add(client, setup, 'drops', 5)
    assert client.post(url, json=body).status_code == 409
    assert [x['quantity'] for x in daily(client, setup)['drops']] == [5]


def test_unrelated_drop_does_not_block_restore(client, setup):
    item, _ = add(client, setup, 'drops', 2)
    post(client, path(setup) + '/drops/' + item['id'] + '/quantity',
         expected_version=item['version'], quantity=0)
    url, body = plan(client, setup)
    other, _ = add(client, setup, 'drops', 5, equipment_type='feet')
    post(client, path(setup) + '/drops/' + other['id'] + '/quantity',
         expected_version=other['version'], quantity=0)
    undo(client, setup)
    assert client.post(url, json=body).status_code == 200
    assert sorted(x['quantity'] for x in daily(client, setup)['drops']) == [2, 5]


def test_same_drop_recreated_and_removed_blocks_old_restore(client, setup):
    def remove():
        item, _ = add(client, setup, 'drops', 1)
        post(client, path(setup) + '/drops/' + item['id'] + '/quantity',
             expected_version=item['version'], quantity=0)
    remove()
    url, body = plan(client, setup)
    remove()
    assert client.post(url, json=body).status_code == 409
    assert not daily(client, setup)['drops']
