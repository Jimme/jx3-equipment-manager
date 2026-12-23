import pytest
from fastapi.testclient import TestClient

from backend.main import create_app


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(tmp_path)) as client:
        yield client


@pytest.fixture
def setup(client):
    cycle = client.post('/api/cycles', json={'name': '测试周期（非游戏数据）'}).json()
    account = client.post('/api/accounts', json={'name': '测试账号'}).json()
    character = client.post(f"/api/accounts/{account['id']}/characters", json={'name': '测试角色'}).json()
    return {'cycle': cycle, 'account': account, 'character': character, 'client': client}


def equipment_payload(setup, **overrides):
    return {'actual_grade':1110,'cycle_origin_id':setup['cycle']['id'], 'equipment_type': 'hat', 'has_constitution_socket': True,
            'green_stats_ok': True, **overrides}


def equipment_url(setup, slot='hat'):
    return f"/api/accounts/{setup['account']['id']}/characters/{setup['character']['id']}/equipment/{slot}"

def whole(setup, version=0):
    items = [dict(nPos=i, dwTabType=6 if i<=2 else 8 if i in (5,6,7,9) else 7,
                  dwTabIndex=100+i, dwTabSubIndex=-1, nStrengthLevel=4, nMaxStrengthLevel=6,
                  dwPermanentEnchantID=0, dwTemporaryEnchantID=0, dwItemFEAEnchantID=0,
                  aDiamondEnchant=[]) for i in range(1,13)]
    return {'cycle':setup['cycle']['id'], 'version':version, 'items':items}


def outfit(setup):
    return equipment_url(setup).split('/equipment/')[0]+'/outfit'


def seed_worn(client,setup):
    preview=client.post(outfit(setup)+'/preview',json=whole(setup))
    assert preview.status_code==200,preview.text
    body=dict(token=preview.json()['token'],request_id='test-seed-001',fixes={'hat':{'base':0}})
    result=client.post(outfit(setup)+'/apply',json=body)
    assert result.status_code==200,result.text
    return body
