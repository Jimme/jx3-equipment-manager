from backend.library import combine, missing


def test_quality_conflict_stays_pending():
    for a,b in [('orange','normal'),('normal','orange')]:
        old = dict(quality=a,grade=1110,green=True,limit=6,holes=[],socket=False,amounts={'atVitalityBase':700},subtype=1)
        fresh = dict(old,quality=b)
        conflict = combine(combine(old,fresh),fresh)
        assert 'quality' not in conflict and conflict['previous_quality']==a and not missing(conflict)


def test_account_and_context(client,setup):
    account = client.post('/api/accounts',json={'name':'Empty'}).json()
    base = '/api/accounts/'+account['id']
    for mode in ['strict','grade','combined']:
        assert client.patch(base+'/preferences',json={'comparison_mode':mode}).is_success
        row = next(a for a in client.get('/api/workspace').json()['accounts'] if a['id']==account['id'])
        assert row['can_delete'] == (mode!='grade')
    assert client.get(base+'/daily?gaps_only=true&with_context=true').json()['mode']=='combined'
    cycle = setup['cycle']
    url = '/api/cycles/'+cycle['id']+'/grade-impact?slot=weapon&version='
    assert client.get(url+str(cycle['version'])).json()['rows']==[]
    assert client.get(url+'-1').status_code==409


def test_impact_aggregates_and_draft_survives_other_cycle(client,setup):
    from .conftest import whole
    from .test_loadouts import preview, save
    from .test_inventory import add
    old=setup['cycle']
    setup['cycle']=client.post('/api/cycles',json={'name':'当前周期'}).json()
    draft=preview(setup,whole(setup))
    assert client.put('/api/cycles/'+old['id'], json=dict(name=old['name'],socket_exempt_types='hat',expected_version=old['version'])).is_success
    save(setup,draft)
    add(client,setup,quantity=3)
    add(client,setup,'drops',quantity=2)
    cycle=setup['cycle']
    url='/api/cycles/'+cycle['id']+'/grade-impact?slot=hat&previous=ring&version='+str(cycle['version'])
    rows=client.get(url).json()['rows']
    assert sum(x['records'] for x in rows)==5
    assert sum(x['quantity'] for x in rows)==8
