from alembic import op
import sqlalchemy as sa

revision = '0017'
down_revision = '0016'


def upgrade():
    op.add_column('equipment_cycles', sa.Column('grade_rules', sa.Text(), nullable=False, server_default='[]'))


def downgrade():
    raise RuntimeError('请使用升级前的快照回退')
