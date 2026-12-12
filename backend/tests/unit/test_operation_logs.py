"""Log files are local operator artifacts, not raw source/event storage."""

import re
from types import SimpleNamespace

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from inspector.errors import DomainError
from inspector.operation_logs import (
    configured_logs,
    queue_config_change,
    ssh_attempt,
    ssh_event,
    ssh_scope,
)


async def test_configuration_log_commits_only_and_escapes_names(tmp_path, monkeypatch):
    monkeypatch.setenv("INSPECTOR_OPERATION_LOG_DIR", str(tmp_path))
    with configured_logs():
        async with AsyncSession() as session:
            async with session.begin():
                queue_config_change(
                    session,
                    action="added",
                    kind="process",
                    project_id="a",
                    id="fixture-process",
                    name="synthetic\nname",
                    actor_id="fixture-actor",
                    revision=2,
                    outcome="success",
                )
            with pytest.raises(ValueError):
                async with session.begin():
                    queue_config_change(session, action="removed", name="rolled-back")
                    raise ValueError("rollback")
        assert (tmp_path / "monitor-ssh.log").read_text("utf-8") == ""
    lines = (tmp_path / "monitor-app.log").read_text("utf-8").splitlines()
    assert len(lines) == 2
    assert re.match(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ INFO configuration.entity", lines[1])
    assert 'name="synthetic\\nname"' in lines[1]
    assert 'action="added"' in lines[1]
    assert lines[1].endswith(
        'action="added" kind="process" name="synthetic\\nname" revision=2 '
        'outcome="success" project_id="a" id="fixture-process" actor_id="fixture-actor"'
    )
    assert "rolled-back" not in "\n".join(lines)


def test_ssh_operator_fields_precede_all_identifiers(tmp_path, monkeypatch):
    monkeypatch.setenv("INSPECTOR_OPERATION_LOG_DIR", str(tmp_path))
    target = SimpleNamespace(host="fixture-host", port=22)
    with configured_logs():
        with ssh_scope(
            "gather logs: plan", project_id="fixture-project", connection_id="fixture-connection"
        ):
            with pytest.raises(DomainError), ssh_attempt("gather logs: plan", target, None):
                ssh_event(
                    "sftp.plan",
                    process_id="fixture-process",
                    host=target.host,
                    port=target.port,
                    path="/logs/app.log",
                    outcome="failed",
                    error="SOURCE_PERMISSION_DENIED",
                    source_revision_ids=["fixture-source"],
                    optional_id=None,
                )
                raise DomainError("SOURCE_PERMISSION_DENIED", "private diagnostic", 422)

    attempted, planned, finished = (tmp_path / "monitor-ssh.log").read_text("utf-8").splitlines()
    assert re.search(
        r'ssh\.attempt cause="gather logs: plan" host="fixture-host" port=22 outcome="started" '
        r'elapsed_ms=\d+ project_id="fixture-project" connection_id="fixture-connection" attempt_id="[\da-f-]+"$',
        attempted,
    )
    assert planned.endswith(
        'cause="gather logs: plan" host="fixture-host" port=22 path="/logs/app.log" '
        'outcome="failed" error="SOURCE_PERMISSION_DENIED" project_id="fixture-project" '
        'connection_id="fixture-connection" process_id="fixture-process" source_revision_ids=["fixture-source"]'
    )
    assert re.search(
        r'ssh\.finished cause="gather logs: plan" host="fixture-host" port=22 outcome="failed" '
        r'error="SOURCE_PERMISSION_DENIED" elapsed_ms=\d+ project_id="fixture-project" '
        r'connection_id="fixture-connection" attempt_id="[\da-f-]+"$',
        finished,
    )
    assert "private diagnostic" not in finished
    assert "optional_id" not in planned


def test_configured_log_directory_requires_existing_folder(tmp_path, monkeypatch):
    monkeypatch.setenv("INSPECTOR_OPERATION_LOG_DIR", str(tmp_path / "absent"))
    with pytest.raises(RuntimeError, match="existing absolute directory"), configured_logs():
        pytest.fail("must not silently disable configured logging")
