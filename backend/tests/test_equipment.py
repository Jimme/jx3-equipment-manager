from concurrent.futures import ThreadPoolExecutor
import json
import sqlite3

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import inspect, select, text

from backend.database import backup_database, make_engine, migrate
from backend.domain import SLOT_KEYS, compare, label
from backend.main import create_app
from backend.models import AuditEvent
from .conftest import equipment_payload, equipment_url


@pytest.mark.parametrize('grade,socket,green,status,reasons', [
    (965, True, True, 'gap', ['品级不足']),
    (1110, False, True, 'grade_met', ['同品级缺体质孔']),
    (1110, True, False, 'grade_met', ['同品级绿字未达标']),
    (1110, False, False, 'grade_met', ['同品级缺体质孔', '同品级绿字未达标']),
    (1110, True, True, 'met', []),
    (1200, False, False, 'met', []),
    (None, False, False, 'missing', ['未装备']),
])
def test_strict_boundaries(grade, socket, green, status, reasons):
    assert compare(grade, socket, green, 1110, 'strict') == {'status': status, 'reasons': reasons}


@pytest.mark.parametrize('socket,green', [(False, False), (False, True), (True, False), (True, True)])
def test_grade_mode(socket, green):
    assert compare(1110, socket, green, 1110, 'grade')['status'] == 'met'


def test_unknown_target_and_labels():
    assert compare(1110, True, True, None, 'strict')['status'] == 'unset'
    assert [label('pt', s, g) for s, g in [(False, False), (False, True), (True, False), (True, True)]] == ['pt-', 'pt-+', 'pt', 'pt+']


@pytest.mark.parametrize('grade,socket,green,status', [
    (965, True, True, 'gap'),
    (1110, False, True, 'grade_met'),
    (1110, True, False, 'grade_met'),
    (1110, False, False, 'grade_met'),
    (1110, True, True, 'met'),
    (1200, False, False, 'met'),
    (None, False, False, 'missing'),
])
def test_combined_boundaries(grade, socket, green, status):
    result = compare(grade, socket, green, 1110, 'combined')
    assert result['status'] == status
    assert result['reasons'] == compare(grade, socket, green, 1110, 'strict')['reasons']
    assert compare(grade, socket, green, None, 'combined')['status'] == 'unset'


def test_existing_populated_0011_cannot_be_silently_replaced(tmp_path):
    from alembic import command
    from alembic.config import Config
    from backend.database import ROOT

    engine = make_engine(tmp_path)
    config = Config(str(ROOT / 'alembic.ini'))
    config.set_main_option('script_location', str(ROOT / 'backend' / 'migrations'))
    with engine.begin() as conn:
        config.attributes['connection'] = conn
        command.upgrade(config, '0011')
        conn.exec_driver_sql("INSERT INTO equipment_cycles (id,name,archived,version) VALUES ('cycle','旧周期',0,0)")
        conn.exec_driver_sql("INSERT INTO equipment_sources (id,cycle_id,source_type,name,short_label,default_grade) VALUES ('source','cycle','测试','旧来源','旧',1110)")
    with pytest.raises(RuntimeError, match='新的空数据目录'):
        migrate(engine)
    with engine.connect() as conn:
        assert conn.exec_driver_sql('SELECT version_num FROM alembic_version').scalar() == '0011'
        assert conn.exec_driver_sql('SELECT default_grade FROM equipment_sources').scalar() == 1110
    engine.dispose()
