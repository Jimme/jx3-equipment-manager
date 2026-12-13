from datetime import datetime

from sqlalchemy import event

from .conftest import equipment_payload
from .test_inventory import add, path
from .test_warehouse_batch import preview, apply


def test_batch_query_budget_and_rollback(client, setup):
    queries = []
    engine = client.app.state.engine

    def record(conn, cursor, statement, params, context, many):
        queries.append(statement.split()[0])

    event.listen(engine, 'before_cursor_execute', record)
    try:
        for size in (1, 12, 60):
            rows = [{'equipment': equipment_payload(setup, note=str(i)), 'quantity': 1} for i in range(size)]
            queries.clear()
            result = preview(client, setup, rows)
            assert result.status_code == 200, result.text
            print(size, queries.count('SELECT'), queries.count('INSERT'))
            assert queries.count('SELECT') <= 10
            assert queries.count('INSERT') == 1
    finally:
        event.remove(engine, 'before_cursor_execute', record)
    assert not client.get('/api/data/export').json()['tables']['equipment_templates']
    assert apply(client, setup, result.json()['preview_id']).status_code == 200
    assert len(client.get(path(setup) + '/daily').json()['warehouse']) == 60


def test_gaps_minimal_and_reference_status(client, setup):
    base = path(setup)
    cycle_path = '/api/cycles/' + setup['cycle']['id'] + '/data'
    assert not client.get(cycle_path).json()['sources'][0]['referenced']
    for i in range(12):
        add(client, setup, note=str(i))
        add(client, setup, 'drops', note=str(i))
    assert client.get(cycle_path).json()['sources'][0]['referenced']
    client.patch(base + '/preferences', json={'target_grade': 1110})
    full = client.get(base + '/daily')
    small = client.get(base + '/daily?skip_unconfigured_gaps=true&gaps_only=true')
    print('response bytes', len(full.content), len(small.content))
    assert small.json() == {k: full.json()[k] for k in ('warehouse', 'gaps')}
    assert len(small.content) < len(full.content)


def test_progress_samples_one_instant(client, setup, monkeypatch):
    import backend.raid_cd as cd
    before = datetime.fromisoformat('2026-11-13T05:59:59+08:00')
    after = datetime.fromisoformat('2026-11-13T06:00:00+08:00')
    monkeypatch.setattr(cd, 'utc_now', lambda: before)
    state = client.put('/api/raid-cd', json={'enabled': True, 'expected_version': 0}).json()
    times = iter([before, after])
    monkeypatch.setattr(cd, 'utc_now', lambda: next(times))
    first = client.get(path(setup) + '/raid-progress').json()['raid_cd']
    second = client.get(path(setup) + '/raid-progress').json()['raid_cd']
    assert state['period_10'] == first['period_10'] != second['period_10']
    assert first['period_25'] == second['period_25']
