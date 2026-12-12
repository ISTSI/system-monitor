"""Scope physical process display-name uniqueness to the owning server."""

import sqlalchemy as sa
from alembic import op

revision = "0018_process_server_names"
down_revision = "0017_logical_topology"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Keep the existing casefolded name digests, row IDs, and foreign keys.
    # Replace the unique index in one MariaDB ALTER TABLE operation.
    op.execute(
        "ALTER TABLE processes DROP INDEX uq_processes_project_name, "
        "ADD CONSTRAINT uq_processes_server_name UNIQUE (project_id, server_id, name_key)"
    )


def downgrade() -> None:
    if op.get_bind().scalar(
        sa.text("SELECT 1 FROM processes GROUP BY project_id, name_key HAVING COUNT(*) > 1 LIMIT 1")
    ):
        raise RuntimeError(
            "Physical process names repeat across servers; downgrade would violate the old uniqueness rule."
        )
    # InnoDB may replace the automatically created FK-supporting index with
    # the new unique index because it has the same (project_id, server_id)
    # prefix. Restore the supporting index before dropping the unique one.
    if not op.get_bind().scalar(
        sa.text(
            "SELECT COUNT(*) FROM information_schema.STATISTICS "
            "WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='processes' "
            "AND INDEX_NAME='fk_processes_scoped_server'"
        )
    ):
        op.execute(
            "ALTER TABLE processes ADD INDEX fk_processes_scoped_server (project_id, server_id)"
        )
    op.execute(
        "ALTER TABLE processes DROP INDEX uq_processes_server_name, "
        "ADD CONSTRAINT uq_processes_project_name UNIQUE (project_id, name_key)"
    )
