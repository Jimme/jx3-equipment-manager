from concurrent.futures import ThreadPoolExecutor
from threading import Event
from datetime import datetime, timedelta, timezone
from sqlalchemy import event, select, update
from sqlalchemy.orm import Session

from backend.domain import SLOT_KEYS
from backend.models import CycleChangePreview
from .conftest import equipment_payload, equipment_url
from .test_inventory import add, path, equip_payload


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
    assert data['daily']['gaps'] == []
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
