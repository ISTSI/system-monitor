"""Verify populated 0017 -> 0018 on an explicitly disposable MariaDB."""

import asyncio
import copy
import json
import os
import re
import secrets
import subprocess
import sys
import traceback
from pathlib import Path

from sqlalchemy import text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker
from verify_optional_connection_upgrade import snapshot
from verify_populated_upgrade import migrate, require_empty_mariadb

from inspector import auth, services, topology
from inspector.config import parse_config
from inspector.database import SCHEMA_REVISION, check_schema, create_engine
from inspector.domain import Principal
from inspector.persistence.models import Process, Project, TopologyState

ROOT = Path(__file__).resolve().parents[3]
BACKEND = ROOT / "backend"
OLD = "0017_logical_topology"
NEW = "0018_process_server_names"


def guard():
    if os.environ.get("SI_TEST_DISPOSABLE_MARIADB") != "1":
        raise RuntimeError("Explicit disposable MariaDB test opt-in required.")
    path = os.environ["INSPECTOR_TEST_CONFIG"]
    env = {k: v for k, v in os.environ.items() if not k.startswith(("SI_DB_", "SI_MIGRATION_DB_"))}
    env.update(
        INSPECTOR_CONFIG_FILE=path,
        SI_MIGRATION_DB_USERNAME=os.environ["SI_MIGRATION_DB_USERNAME"],
        SI_MIGRATION_DB_PASSWORD_FILE=os.environ["SI_MIGRATION_DB_PASSWORD_FILE"],
    )
    raw = Path(path).read_bytes()
    runtime = parse_config(raw, environment={})
    migrator = parse_config(raw, environment=env, migration=True)
    assert re.fullmatch(r"inspector_test_names_upgrade_[a-z0-9]+", runtime.database.name)
    assert runtime.database.username != migrator.database.username
    assert runtime.database.password_file != migrator.database.password_file
    return runtime, migrator, env


async def seed(config):
    engine = create_engine(config.database)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False).begin() as session:
            admin = await auth.bootstrap_admin(
                session, "names-upgrade-admin", "Synthetic admin", secrets.token_urlsafe(32)
            )
            actor = Principal(admin.id, admin.role, admin.auth_version)
            project = await services.create_project(
                session, actor, "Synthetic names", "", project_id="names-upgrade"
            )
            state = await session.get(TopologyState, project.id)
            value = json.loads((ROOT / "examples/project.example.json").read_text(encoding="utf-8"))
            value["project"].update(id=project.id, name=project.name, revision=project.revision)
            await topology.save(
                session, actor, project, state, value, confirmed_deletions=False, reparent=False
            )
            return actor
    finally:
        await engine.dispose()


async def verify_index(config, new):
    engine = create_engine(config.database)
    try:
        async with engine.connect() as db:
            if new:
                await check_schema(db)
            names = (
                await db.execute(
                    text(
                        "SELECT INDEX_NAME, COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='processes' AND NON_UNIQUE=0 ORDER BY INDEX_NAME, SEQ_IN_INDEX"
                    )
                )
            ).all()
            keys = {}
            for index, column in names:
                keys.setdefault(index, []).append(column)
            assert keys == {
                "PRIMARY": ["project_id", "id"],
                **(
                    {"uq_processes_server_name": ["project_id", "server_id", "name_key"]}
                    if new
                    else {"uq_processes_project_name": ["project_id", "name_key"]}
                ),
            }
    finally:
        await engine.dispose()


async def rename(config, actor):
    engine = create_engine(config.database)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False).begin() as session:
            project = await session.get(Project, "names-upgrade")
            state = await session.get(TopologyState, project.id)
            value = copy.deepcopy(state.config)
            processes = {p["id"]: p for p in value["processes"]}
            processes["p-ingest-a"]["name"] = "Shared service"
            processes["p-parser-a"]["name"] = "Shared service"
            original = {(p["id"], p["server_id"]) for p in value["processes"]}
            result = await topology.save(
                session, actor, project, state, value, confirmed_deletions=False, reparent=False
            )
            assert {(p["id"], p["server_id"]) for p in result["config"]["processes"]} == original
        async with async_sessionmaker(engine).begin() as session:
            row = await session.get(Process, ("names-upgrade", "p-parser-a"))
            try:
                await session.execute(
                    update(Process)
                    .where(Process.project_id == "names-upgrade", Process.id == "p-router-a")
                    .values(name=row.name, name_key=row.name_key)
                )
            except IntegrityError:
                await session.rollback()
            else:
                raise AssertionError("Same-server duplicate was accepted.")
    finally:
        await engine.dispose()


def downgrade(env):
    return subprocess.run(
        [sys.executable, "-m", "alembic", "-c", str(BACKEND / "alembic.ini"), "downgrade", OLD],
        cwd=BACKEND,
        env=env,
        capture_output=True,
        timeout=120,
        check=False,
    )


def main():
    phase = "guard"
    try:
        runtime, migrator, env = guard()
        assert SCHEMA_REVISION == NEW
        asyncio.run(require_empty_mariadb(migrator))
        phase = "seed_0017"
        migrate(OLD, env)
        actor = asyncio.run(seed(runtime))
        before = asyncio.run(snapshot(runtime))
        assert len(before["processes"]) == 5
        asyncio.run(verify_index(runtime, False))
        phase = "upgrade_preservation"
        migrate(NEW, env)
        asyncio.run(verify_index(runtime, True))
        assert asyncio.run(snapshot(runtime)) == before
        phase = "rollback_without_duplicates"
        rollback = downgrade(env)
        if rollback.returncode:
            diagnostic = rollback.stderr.decode(errors="replace")
            print(
                json.dumps(
                    {
                        "downgrade_error_codes": re.findall(r"\((\d{4}),", diagnostic),
                        "fk_index_in_use": "needed in a foreign key constraint" in diagnostic,
                    }
                )
            )
        assert rollback.returncode == 0
        asyncio.run(verify_index(runtime, False))
        assert asyncio.run(snapshot(runtime)) == before
        migrate(NEW, env)
        phase = "new_names"
        asyncio.run(rename(runtime, actor))
        after = asyncio.run(snapshot(runtime))
        phase = "downgrade_guard"
        failed = downgrade(env)
        assert (
            failed.returncode != 0
            and b"Physical process names repeat across servers" in failed.stderr
        )
        asyncio.run(verify_index(runtime, True))
        assert asyncio.run(snapshot(runtime)) == after
        print(
            json.dumps(
                {
                    "passed": True,
                    "from": OLD,
                    "to": NEW,
                    "tables_preserved": len(before),
                    "duplicate_names_across_servers": True,
                    "same_server_rejected": True,
                    "downgrade_guard": True,
                }
            )
        )
    except Exception as error:
        print(
            json.dumps(
                {
                    "error_type": type(error).__name__,
                    "frames": [
                        {"file": Path(f.filename).name, "function": f.name, "line": f.lineno}
                        for f in traceback.extract_tb(error.__traceback__)
                    ],
                }
            )
        )
        print(
            json.dumps(
                {
                    "passed": False,
                    "phase": phase,
                    "reason": "Disposable schema retained; private diagnostics suppressed.",
                }
            )
        )
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
