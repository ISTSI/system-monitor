"""Real MariaDB commits produce human-readable configuration change records."""

import pytest

from inspector.operation_logs import configured_logs

pytestmark = [pytest.mark.mariadb, pytest.mark.asyncio(loop_scope="session")]


async def test_entity_log_records_committed_add_edit_remove(foundation, tmp_path, monkeypatch):
    monkeypatch.setenv("INSPECTOR_OPERATION_LOG_DIR", str(tmp_path))
    path = f"/api/v1/projects/{foundation.project_a}/topology"
    with configured_logs():
        async with foundation.client(foundation.database.administrator) as client:
            current = (await client.get(path)).json()
            for revision, name in ((1, "Synthetic subsystem"), (2, "Renamed subsystem"), (3, None)):
                config = current["config"]
                config["subsystems"] = (
                    [dict(id="log-test", name=name, description="", tags=[])] if name else []
                )
                result = await client.put(
                    path,
                    json={
                        "expected_revision": revision,
                        "config": config,
                        "confirmed_deletions": revision == 3,
                    },
                )
                assert result.status_code == 200, result.text
                current = result.json()
            stale = await client.put(
                path, json={"expected_revision": 1, "config": current["config"]}
            )
            assert stale.status_code == 409
    lines = (tmp_path / "monitor-app.log").read_text("utf-8").splitlines()
    changes = [line for line in lines if "configuration.entity" in line and 'id="log-test"' in line]
    assert len(changes) == 3
    assert 'action="added"' in changes[0] and 'name="Synthetic subsystem"' in changes[0]
    assert 'action="updated"' in changes[1] and 'changed_fields=["name"]' in changes[1]
    assert 'action="removed"' in changes[2] and 'name="Renamed subsystem"' in changes[2]
    assert all(f'project_id="{foundation.project_a}"' in line for line in changes)
    for line in changes:
        assert line.index(" name=") < line.index(" project_id=")
        assert line.index(" outcome=") < line.index(" project_id=")
        assert line.endswith('id="log-test"')
    assert changes[1].index(" changed_fields=") < changes[1].index(" project_id=")
    audits = [
        line for line in lines if "configuration.audit" in line and 'action="topology.edit"' in line
    ]
    assert len(audits) == 3
    assert all(line.index(" outcome=") < line.index(" project_id=") for line in audits)
