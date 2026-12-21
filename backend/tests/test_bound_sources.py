from sqlalchemy.exc import IntegrityError
import pytest

from .conftest import equipment_payload, equipment_url
from .test_inventory import add, daily, path


def test_equal_grade_cycles_stay_distinct(client, setup):
    other = client.post('/api/cycles', json={'name': '新周期'}).json()
    old_stock, _ = add(client, setup)
    new_stock, _ = add(client, setup, cycle_origin_id=other['id'])
    assert old_stock['id'] != new_stock['id']
    assert old_stock['equipment']['cycle_origin_id'] == setup['cycle']['id']
    assert new_stock['equipment']['cycle_origin_id'] == other['id']
    assert client.put(equipment_url(setup), json={'expected_version': 0, 'equipment': equipment_payload(setup)}).status_code == 200
    assert client.put(equipment_url(setup), json={'expected_version': 1, 'equipment': equipment_payload(setup, note='更正备注')}).status_code == 200
    assert len(daily(client, setup)['warehouse']) == 2
    with pytest.raises(IntegrityError), client.app.state.engine.begin() as connection:
        connection.exec_driver_sql("UPDATE equipment_templates SET actual_grade=0")


def test_stale_grade_rejected_before_first_use_and_backup_roundtrip(client, setup):
    draft = equipment_payload(setup, expected_source_grade=1110)
    assert client.put(equipment_url(setup), json={'expected_version': 0, 'equipment': draft}).status_code == 422
    assert client.get('/api/templates').json() == []
    assert client.put(equipment_url(setup), json={'expected_version': 0, 'equipment': equipment_payload(setup, actual_grade=1200)}).status_code == 200
    exported = client.get('/api/data/export').json()
    table = exported['tables']['equipment_templates']
    assert len(table) == 1 and table[0]['actual_grade']==1200 and 'source_id' not in table[0]
    name = client.post('/api/data/backups').json()['name']
    response = client.post(f'/api/data/backups/{name}/restore-preview')
    assert response.status_code == 200 and response.json()['unchanged']
    exported['schema_revision'] = '0011'
    assert client.post('/api/data/import-preview', json=exported).status_code == 422


def test_legacy_upgrade_and_restore(tmp_path):
    from alembic import command
    from alembic.config import Config
    from backend.database import ROOT, make_engine, migrate
    from backend.data_management import sqlite_document, validate_document, document, snapshot
    from sqlalchemy.orm import Session
    engine = make_engine(tmp_path)
    config = Config(str(ROOT / 'alembic.ini'))
    config.set_main_option('script_location', str(ROOT / 'backend' / 'migrations'))
    with engine.connect() as conn:
        conn.connection.driver_connection.execute('PRAGMA foreign_keys=OFF')
        with conn.begin():
            config.attributes['connection'] = conn
            command.upgrade(config, '0012')
            conn.exec_driver_sql("INSERT INTO workspace_settings(id,version_seed) VALUES (1,0)")
            conn.exec_driver_sql("INSERT INTO equipment_cycles (id,name,archived,version) VALUES ('c','测试',1,0)")
            conn.exec_driver_sql("INSERT INTO equipment_sources VALUES ('s','c','测试','旧来源','旧',1110,0)")
            conn.exec_driver_sql("INSERT INTO equipment_templates VALUES ('t','s','hat',1,1,8,'帽子','原备注')")
        conn.connection.driver_connection.execute('PRAGMA foreign_keys=ON')
    migrate(engine)
    backup = next((tmp_path/'backups').glob('*.sqlite3'))
    restored = sqlite_document(backup.read_bytes(), tmp_path)
    with Session(engine) as session:
        assert restored == snapshot(session)
    legacy = {**document(restored), 'schema_revision':'0012'}
    row = legacy['tables']['equipment_templates'][0]
    assert row.pop('actual_grade') == 1110 and row.pop('cycle_origin_id') == 'c'
    assert row.pop('catalog_constitution') is None
    row['source_id'] = 's'
    assert validate_document(legacy,tmp_path)['equipment_templates'][0]['cycle_origin_id'] == 'c'
    engine.dispose()
