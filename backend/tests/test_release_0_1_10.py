from .conftest import seed_worn, outfit, whole
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from sqlalchemy import event

from backend.drop_merge import merge_drop_rows
from .conftest import equipment_payload, equipment_url
from .test_inventory import add, daily, path


@pytest.mark.parametrize('target', ['warehouse', 'drops'])
def test_inventory_edit_split_merge_replay_and_shared_reference(client, setup, target):
    stock, original = add(client, setup, target, quantity=4)
    seed_worn(client,setup)
    other, _ = add(client, setup, target, quantity=2, actual_grade=1200)
    body = {**original, 'request_id': str(uuid4()), 'expected_version': stock['version'], 'quantity': 1,
            'equipment': equipment_payload(setup, actual_grade=1200)}
    url = path(setup) + f"/{target}/{stock['id']}/edit"
    response = client.post(url, json=body)
    assert response.status_code == 200, response.text
    assert response.json()['id'] == other['id'] and response.json()['quantity'] == 3
    assert client.post(url, json=body).json() == response.json()
    items = daily(client, setup)[target]
    assert sorted(row['quantity'] for row in items) == [3, 3]
    assert client.get(path(setup) + '/matrix').json()['cells'][setup['character']['id']]['hat']['raw']['dwTabIndex'] == 104
    assert client.post(url, json={**body, 'request_id': str(uuid4())}).status_code == 409
    current = next(row for row in items if row['id'] == stock['id'])
    all_body = {**body, 'request_id': str(uuid4()), 'expected_version': current['version'], 'quantity': 3}
    assert client.post(url, json=all_body).json()['quantity'] == 6
    assert len(daily(client, setup)[target]) == 1
    assert any(row['title'].startswith('更正') for row in client.get(path(setup) + '/history').json())


def test_inventory_edit_noop_and_account_boundary(client, setup):
    stock, original = add(client, setup, quantity=2)
    url = path(setup) + f"/warehouse/{stock['id']}/edit"
    before = len(client.get('/api/data/export').json()['tables']['audit_events'])
    body = {**original, 'request_id': str(uuid4()), 'expected_version': stock['version']}
    assert client.post(url, json=body).json()['version'] == stock['version']
    assert len(client.get('/api/data/export').json()['tables']['audit_events']) == before
    other = client.post('/api/accounts', json={'name': '隔离账号'}).json()
    assert client.post(url.replace(setup['account']['id'], other['id']), json=body).status_code == 404


def test_history_query_count_is_bounded_for_memos(client, setup):
    for index in range(17):
        add(client,setup,actual_grade=1000+index)
    queries = []
    def count(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith('SELECT'):
            queries.append(statement)
    event.listen(client.app.state.engine, 'before_cursor_execute', count)
    try:
        history = client.get(path(setup) + '/history').json()
    finally:
        event.remove(client.app.state.engine, 'before_cursor_execute', count)
    assert len(history) == 17 and len(queries) <= 5
def test_drop_merge_overflow_is_explicit():
    rows = [{'id': str(index), 'created_at': str(index), 'account_id': 'a', 'config_id': 'c', 'quantity': 2147483647, 'version': 0} for index in range(2)]
    with pytest.raises(ValueError, match='数量上限'):
        merge_drop_rows(rows)
