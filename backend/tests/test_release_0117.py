from datetime import datetime

from sqlalchemy import event

from .conftest import equipment_payload
from .test_inventory import add, path


def test_gaps_minimal_and_reference_status(client, setup):
    base = path(setup)
    cycle_path = '/api/cycles/' + setup['cycle']['id'] + '/data'
    for i in range(12):
        add(client, setup, note=str(i))
        add(client, setup, 'drops', note=str(i))
    client.patch(base + '/preferences', json={'target_grade': 1110})
    full = client.get(base + '/daily')
    small = client.get(base + '/daily?skip_unconfigured_gaps=true&gaps_only=true')
    print('response bytes', len(full.content), len(small.content))
    assert small.json() == {'warehouse': [], 'gaps': []}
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
