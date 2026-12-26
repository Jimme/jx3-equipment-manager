from .test_inventory import add, daily, path, request_id


def test_batch_target_appears_or_changes(client, setup):
    drops = [add(client, setup, 'drops', quantity=2, actual_grade=g)[0] for g in (1000, 1200)]
    rows = [dict(id=d['id'], expected_version=d['version']) for d in drops]
    url = path(setup)+'/drops/batch-transfer'
    stock, _ = add(client, setup, actual_grade=1200)
    def reject():
        before = daily(client, setup)
        response = client.post(url, json=dict(request_id=request_id(), rows=rows))
        assert response.status_code == 409 and '目标库存' in response.text
        assert daily(client, setup) == before
    reject()
    rows[1]['expected_stock'] = {k:stock[k] for k in ('id', 'version', 'quantity')}
    add(client, setup, actual_grade=1200)
    reject()
    latest = daily(client, setup)['warehouse'][0]
    rows[1]['expected_stock'] = {k:latest[k] for k in ('id','version','quantity')}
    rows[1]['expected_stock']['id'] = 'different-stack'
    reject()
