"""Add scoped logical topology; existing process and flow identities remain intact."""

import sqlalchemy as sa
from alembic import op

revision = "0017_logical_topology"
down_revision = "0016_optional_connection"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "\nCREATE TABLE logical_processes (\n\tproject_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, \n\tid VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, \n\tname VARCHAR(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL, \n\tname_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, \n\tpayload JSON NOT NULL, \n\tCONSTRAINT pk_logical_processes PRIMARY KEY (project_id, id), \n\tCONSTRAINT fk_logical_processes_identity FOREIGN KEY(project_id, id) REFERENCES entity_identities (project_id, id), \n\tCONSTRAINT uq_logical_processes_project_name UNIQUE (project_id, name_key)\n)ENGINE=InnoDB CHARSET=utf8mb4 COLLATE utf8mb4_bin\n\n"
    )
    op.execute(
        "\nCREATE TABLE logical_memberships (\n\tproject_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, \n\tprocess_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, \n\tlogical_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, \n\tCONSTRAINT pk_logical_memberships PRIMARY KEY (project_id, process_id), \n\tCONSTRAINT fk_logical_membership_process FOREIGN KEY(project_id, process_id) REFERENCES processes (project_id, id), \n\tCONSTRAINT fk_logical_membership_group FOREIGN KEY(project_id, logical_id) REFERENCES logical_processes (project_id, id)\n)ENGINE=InnoDB CHARSET=utf8mb4 COLLATE utf8mb4_bin\n\n"
    )
    op.execute(
        "\nCREATE TABLE logical_flows (\n\tsource_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, \n\ttarget_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, \n\tproject_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, \n\tid VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, \n\tname VARCHAR(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL, \n\tname_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, \n\tpayload JSON NOT NULL, \n\tCONSTRAINT pk_logical_flows PRIMARY KEY (project_id, id), \n\tCONSTRAINT fk_logical_flow_source FOREIGN KEY(project_id, source_id) REFERENCES logical_processes (project_id, id), \n\tCONSTRAINT fk_logical_flow_target FOREIGN KEY(project_id, target_id) REFERENCES logical_processes (project_id, id), \n\tCONSTRAINT fk_logical_flows_identity FOREIGN KEY(project_id, id) REFERENCES entity_identities (project_id, id), \n\tCONSTRAINT uq_logical_flows_project_name UNIQUE (project_id, name_key)\n)ENGINE=InnoDB CHARSET=utf8mb4 COLLATE utf8mb4_bin\n\n"
    )


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT COUNT(*) FROM logical_processes")) or any(
        op.get_bind().scalar(
            sa.text(
                f"SELECT COUNT(*) FROM {table} WHERE JSON_CONTAINS_PATH(config, 'one', '$.logical_processes')"
            )
        )
        for table in ("topology_states", "topology_snapshots", "config_previews")
    ):
        raise RuntimeError("Logical topology is persisted; downgrade would lose definitions.")
    op.drop_table("logical_flows")
    op.drop_table("logical_memberships")
    op.drop_table("logical_processes")
