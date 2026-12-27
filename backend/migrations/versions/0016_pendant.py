from alembic import op
import sqlalchemy as sa

revision = '0016'
down_revision = '0015'


def upgrade():
    op.add_column('equipment_templates', sa.Column('pendant', sa.Text()))


def downgrade():
    raise RuntimeError('请从升级前的 0015 快照恢复')
