import json
from backend import catalog


def sample():
    row = dict(ID=10, Name='模拟', Level=88, SubType=6, GetType='示意', Quality=4)
    for i in range(1, 17):
        row[f'Magic{i}Type'] = False
    for i in range(1, 4):
        row[f'DiamondAttributeID{i}'] = False
    return row


def test_catalog_uses_only_equipment_properties():
    row = sample()
    row.update(DiamondAttributeID1=1, _DiamondAttributeID1=['atVitalityBase'],
               Magic1Type=1, _Magic1Type={'attr': ['atPhysicsShieldBase']},
               Magic2Type=2, _Magic2Type={'attr': ['atMagicShield']},
               Magic3Type=3, _Magic3Type={'attr': ['atHasteBase']})
    assert catalog.project(row) == dict(quality_code=4,quality='normal',id=10, name='模拟', grade=88, subtype=6, hint='示意', socket=True, green=True)
    row['_DiamondAttributeID1'] = ['atMagicShield']
    row['_Magic2Type'] = {'attr': ['atVitalityBase']}
    assert catalog.project(row)['green'] is False
    assert catalog.project(row)['socket'] is False
    del row['_Magic2Type'], row['_DiamondAttributeID1']
    assert catalog.project(row)['green'] is None
    assert catalog.project(row)['socket'] is None
    row.update(DiamondAttributeID4=9)
    assert catalog.project(row)['socket'] is None


def test_catalog_shape():
    one = sample()
    assert catalog.normalize(one, [10])[0]['id'] == 10
    assert catalog.normalize([one, one, dict(one, ID=12)], [10, 11]) == []
    assert [x['id'] for x in catalog.normalize([dict(one, ID=11), one], [10, 11])] == [11, 10]
    assert catalog.normalize(dict(one, Level=False), [10]) == []


def test_private_lookup(client, monkeypatch):
    monkeypatch.delenv('JX3_CATALOG_ENABLED', raising=False)
    calls = []

    class Fake:
        status = 200

        def __init__(self, host, timeout):
            assert host == 'node.jx3box.com' and timeout > 0

        def request(self, method, path, body, headers):
            calls.append((method, path, json.loads(body)))

        def getresponse(self):
            return self

        def read(self, limit):
            return json.dumps(sample()).encode()

        def close(self):
            pass

        def getheader(self, name):
            return '3'

    monkeypatch.setattr(catalog.http.client, 'HTTPSConnection', Fake)
    monkeypatch.setattr(catalog, '_retry_at', 0)
    url = '/api/catalog/lookup'
    query = dict(kind=7, ids=[10, 10])
    assert client.post(url, json=query).status_code == 403
    monkeypatch.setenv('JX3_CATALOG_ENABLED', '1')
    for invalid in [dict(query, code='x'), dict(query, ids=[False]), dict(query, ids=[1]*13), dict(query, kind=9)]:
        assert client.post(url, json=invalid).status_code == 422
    assert not calls
    assert client.post(url, json=query).json()[0]['id'] == 10
    assert calls == [('POST', '/resource/std/armor', {'ids': [10]})]
    Fake.status = 429
    assert client.post(url, json=query).status_code == 429
    assert client.post(url, json=query).status_code == 429
    assert len(calls) == 2


def test_fixed_constitution_is_separate_from_holes_and_ambiguous_values():
    row = sample()
    row.update(Magic4Type=1, _Magic4Type={'attr':['atVitalityBase','641','641']})
    assert catalog.project(row)['amounts'] == {'atVitalityBase':641}
    assert catalog.project(row)['socket'] is False
    row.update(Magic5Type=2, _Magic5Type={'attr':['atVitalityBase','20','20']})
    assert 'amounts' not in catalog.project(row)
    row['_Magic4Type']['attr'][2] = '900'
    row['Magic5Type'] = False
    del row['_Magic5Type']
    assert 'amounts' not in catalog.project(row)


def test_pendant_quality_is_not_grade():
    row=sample()
    row.update(SubType=7,Quality=5)
    assert catalog.project(row)['quality']=='orange'
    row['Quality']=4
    assert catalog.project(row)['quality']=='normal'
    row['Quality']=99
    assert 'quality' not in catalog.project(row)
