from backend.domain import compare, SLOTS
from .test_inventory import add, daily, path


def test_mixed_known_and_unknown():
    for mode in ('strict', 'combined'):
        result = compare(100, False, None, 100, mode)
        assert result['reasons'] == ['同品级缺体质孔', '绿字待核实']
        assert compare(100, True, None, 100, mode)['status'] == 'unset'
        assert compare(100, None, True, 100, mode, False)['status'] == 'met'
        assert compare(101, None, None, 100, mode)['status'] == 'met'
        assert compare(100, None, False, 100, mode)['reasons'] == ['同品级绿字未达标', '孔待核实']


def test_empty_account_guard(client, setup):
    def eligible():
        return {a['id']:a['can_delete'] for a in client.get('/api/workspace').json()['accounts']}
    empty = client.post('/api/accounts',json={'name':'空账号'}).json()['id']
    assert eligible()[empty]
    assert not eligible()[setup['account']['id']]
    client.patch('/api/accounts/'+empty+'/preferences',json={'target_grade':100})
    assert not eligible()[empty]


def test_tradeoff_is_not_an_upgrade(client, setup, monkeypatch):
    client.patch(path(setup)+'/preferences',json={'target_grade':1110})
    add(client, setup, green_stats_ok=False)
    add(client, setup)
    def sample(session, account, characters):
        cells = {k: {'status':'unset'} for k,_ in SLOTS}
        cells['hat'] = dict(status='gap', label='1110-', reasons=['缺孔'], equipment=dict(
            actual_grade=1110, has_constitution_socket=False, socket_applicable=True, green_stats_ok=True))
        for cell in cells.values():
            if cell.get('equipment'):
                cell['equipment'].update(comparison_grade=1110,possible_grades=[1110])
        return {c.id:{'cells':cells} for c in characters}
    monkeypatch.setattr('backend.loadouts.matrix',sample)
    results = daily(client,setup)
    items = {i['equipment']['green_stats_ok']:i['id'] for i in results['warehouse']}
    gap = results['gaps'][0]
    assert gap['candidate_ids']==[items[True]]
    assert gap['tradeoff_ids']==[items[False]]
