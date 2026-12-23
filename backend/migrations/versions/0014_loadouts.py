from alembic import op
from backend.models import Loadout, BuffRule, LocalFact

revision = '0014'
down_revision = '0013'


def upgrade():
    db=op.get_bind()
    for name in ('game_accounts','equipment_cycles','equipment_templates','characters'):
        if db.exec_driver_sql(f'SELECT 1 FROM {name} LIMIT 1').first():
            raise RuntimeError('请保留旧库并使用独立空目录')
    for table in ('character_equipment', 'character_slot_settings', 'character_calculation_settings'):
        op.drop_table(table)
    op.drop_table('equipment_templates')
    db.exec_driver_sql("""CREATE TABLE equipment_templates (
        id VARCHAR PRIMARY KEY NOT NULL,
        cycle_origin_id VARCHAR NOT NULL REFERENCES equipment_cycles(id),
        actual_grade INTEGER NOT NULL CHECK(actual_grade BETWEEN 1 AND 2147483647),
        catalog_constitution INTEGER CHECK(catalog_constitution BETWEEN 0 AND 2147483647),
        equipment_type VARCHAR NOT NULL CHECK(equipment_type IN
            ('hat','chest','belt','weapon','ranged','wrist','legs','feet','necklace','pendant','ring')),
        has_constitution_socket BOOLEAN CHECK(has_constitution_socket IN (0,1)),
        green_stats_ok BOOLEAN CHECK(green_stats_ok IN (0,1)),
        base_constitution_override INTEGER CHECK(base_constitution_override >= 0),
        name VARCHAR NOT NULL, note TEXT NOT NULL)""")
    op.create_index('ix_equipment_templates_cycle_origin_id','equipment_templates',['cycle_origin_id'])
    for model in (Loadout, BuffRule, LocalFact):
        model.__table__.create(op.get_bind())


def downgrade():
    raise RuntimeError('请恢复旧版独立数据库')
