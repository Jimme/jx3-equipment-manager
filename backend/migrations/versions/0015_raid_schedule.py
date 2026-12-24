from alembic import op
import sqlalchemy as sa

revision = '0015'
down_revision = '0014'


def upgrade():
    op.add_column('characters', sa.Column('raid_extra', sa.Text(), nullable=False, server_default='[]'))
    # NULL reads the original three rules and their persisted CD cursors.
    op.add_column('raid_cd_settings', sa.Column('schedule', sa.Text()))


def downgrade():
    raise RuntimeError('请从升级前的 0014 快照恢复')
