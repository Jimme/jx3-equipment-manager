"""Keep historical sources but store the actual grade and cycle on each template."""
from alembic import op

revision = '0013'
down_revision = '0012'


def upgrade():
    db = op.get_bind()
    db.exec_driver_sql('DROP TRIGGER bound_source_grade')
    db.exec_driver_sql("""CREATE TABLE graded_templates (
        id VARCHAR PRIMARY KEY NOT NULL,
        cycle_origin_id VARCHAR NOT NULL REFERENCES equipment_cycles(id),
        actual_grade INTEGER NOT NULL CHECK(actual_grade BETWEEN 1 AND 2147483647),
        catalog_constitution INTEGER CHECK(catalog_constitution BETWEEN 0 AND 2147483647),
        equipment_type VARCHAR NOT NULL CHECK(equipment_type IN
            ('hat','chest','belt','weapon','ranged','wrist','legs','feet','necklace','pendant','ring')),
        has_constitution_socket BOOLEAN NOT NULL CHECK(has_constitution_socket IN (0,1)),
        green_stats_ok BOOLEAN NOT NULL CHECK(green_stats_ok IN (0,1)),
        base_constitution_override INTEGER CHECK(base_constitution_override >= 0),
        name VARCHAR NOT NULL, note TEXT NOT NULL)""")
    db.exec_driver_sql("""INSERT INTO graded_templates
        SELECT t.id, s.cycle_id, s.actual_grade, NULL, t.equipment_type, t.has_constitution_socket,
               t.green_stats_ok, t.base_constitution_override, t.name, t.note
        FROM equipment_templates t LEFT JOIN equipment_sources s ON s.id=t.source_id""")
    op.drop_table('equipment_templates')
    op.rename_table('graded_templates', 'equipment_templates')
    op.create_index('ix_equipment_templates_cycle_origin_id', 'equipment_templates', ['cycle_origin_id'])
    for table in ('cycle_change_previews', 'data_change_previews'):
        db.exec_driver_sql(f'DELETE FROM {table}')


def downgrade():
    raise RuntimeError('请用升级前的备份和旧版镜像恢复')
