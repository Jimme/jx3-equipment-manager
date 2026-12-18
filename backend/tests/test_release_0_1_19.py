from concurrent.futures import ThreadPoolExecutor
from threading import Event
from datetime import datetime, timedelta, timezone
from sqlalchemy import event, select, update
from sqlalchemy.orm import Session

from backend.domain import SLOT_KEYS
from backend.models import CycleChangePreview
from .conftest import equipment_payload, equipment_url
from .test_inventory import add, path, equip_payload
from .test_release_0_1_10 import manual, preview, apply
from .test_warehouse_batch import batch_row, preview as stock_preview


def test_readonly_snapshot_receipt_and_cd(client, setup):
    base = path(setup)
    item, payload = add(client, setup)
    url = '/api/receipts/' + payload['request_id']
    statements = []

    @event.listens_for(client.app.state.engine, 'before_cursor_execute')
    def capture(conn, cursor, statement, *args):
        statements.append(statement)

    assert client.get(url + '?account_id=other').json()['status'] == 'unknown'
    assert client.get(url + '?account_id=' + setup['account']['id']).json()['status'] == 'saved'
    for endpoint in ['/api/workspace', base + '/matrix', base + '/raid-progress']:
        assert client.get(endpoint).is_success
    assert 'BEGIN IMMEDIATE' not in statements
    statements.clear()
    data = client.get(base + '/snapshot?gaps=true').json()
    assert data['matrix']['account']['id'] == setup['account']['id']
    assert data['daily']['warehouse'][0]['id'] == item['id']
    assert len(data['daily']['gaps']) == 12
    assert statements.count('BEGIN') == 1
    assert all(s.startswith(('BEGIN', 'SELECT')) for s in statements)


def test_preference_field_conflicts(client, setup):
    url = path(setup) + '/preferences'
    account = client.get(path(setup) + '/matrix').json()['account']
    base = {'expected_version': account['version'], 'expected_target_grade': account['target_grade']}
    assert client.patch(url, json={**base, 'target_grade': 1110}).is_success
    assert client.patch(url, json={**base, 'target_grade': 965}).status_code == 409
    result = client.patch(url, json={'comparison_mode': 'grade', 'expected_comparison_mode': account['comparison_mode']})
    assert result.json()['target_grade'] == 1110
    assert client.patch(url, json={'target_grade': 965, 'expected_version': account['version'] + 1}).status_code == 409


def test_constant_batch_reads(client, setup):
    statements = []

    @event.listens_for(client.app.state.engine, 'before_cursor_execute')
    def capture(conn, cursor, statement, *args):
        if statement.startswith('SELECT'):
            statements.append(statement)

    for version in [0, 1]:
        counts = []
        for size in (1, 6, 12):
            statements.clear()
            token = preview(client, setup, [dict(manual(setup, s, green_stats_ok=not version),
                                                  expected_version=version) for s in SLOT_KEYS[:size]])
            counts.append(len(statements))
        assert len(set(counts)) == 1
        statements.clear()
        assert apply(client, setup, token).is_success
        assert len(statements) < 16


def test_cycle_scope_expiry_and_replay(client, setup):
    url = '/api/cycles/' + setup['cycle']['id']
    version = client.get(url + '/data').json()['cycle']['version']
    rows = [{'actual_grade': setup['source']['actual_grade'], 'equipment_type': 'hat', 'constitution': 123}]

    def prepare():
        return client.post(url + '/data/base/preview', json={'expected_version': version, 'rows': rows}).json()['preview_id']

    def commit(token):
        return client.post(url + '/changes/' + token + '/apply')

    old = prepare()
    scope = client.get(url + '/socket-impact?types=hat').json()['scope']
    assert client.put(equipment_url(setup), json={'expected_version': 0, 'equipment': equipment_payload(setup)}).is_success
    assert commit(old).status_code == 409
    assert client.put(url, json={'name': setup['cycle']['name'], 'expected_version': version,
                                 'expected_scope': scope, 'socket_exempt_types': 'hat'}).status_code == 409
    with Session(client.app.state.engine) as session:
        session.execute(update(CycleChangePreview).values(created_at=(datetime.now(timezone.utc)-timedelta(days=60)).isoformat()))
        session.commit()
    fresh = prepare()
    add(client, setup, equipment_type='chest')
    result = commit(fresh)
    assert result.is_success and commit(fresh).json() == result.json()
    with Session(client.app.state.engine) as session:
        assert session.scalars(select(CycleChangePreview)).one().rows_json == ''


def test_zero_net_warehouse_exchange(client, setup):
    first, a = add(client, setup)
    second, b = add(client, setup, green_stats_ok=False)
    grade = setup['source']['actual_grade']
    response = stock_preview(client, setup, [batch_row(setup, first, b, grade, 1), batch_row(setup, second, a, grade, 1)])
    assert response.json() == {'unchanged': True, 'changes': [], 'added': 0}


def test_equip_between_snapshot_queries(client, setup):
    item, _ = add(client, setup)
    hit, resume = Event(), Event()
    base = path(setup)

    @event.listens_for(client.app.state.engine, 'after_cursor_execute')
    def pause(conn, cursor, stmt, *args):
        if 'FROM warehouse_stacks' in stmt and stmt.startswith('SELECT') and not hit.is_set():
            hit.set()
            assert resume.wait(15)

    with ThreadPoolExecutor(1) as pool:
        first = pool.submit(client.get, base + '/snapshot')
        try:
            assert hit.wait(10)
            assert client.post(base + '/warehouse/' + item['id'] + '/equip', json=equip_payload(setup, item)).is_success
        finally:
            resume.set()
        for response, expected in [(first.result(), 1), (client.get(base + '/snapshot'), 0)]:
            snapshot = response.json()
            assert sum(i['quantity'] for i in snapshot['daily']['warehouse']) == expected
            cell = snapshot['matrix']['cells'][setup['character']['id']]['hat']
            assert bool(cell['equipment']) == (expected == 0)
