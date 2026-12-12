"""Protected, bounded operator logs; never serialize credentials or raw events."""

import asyncio
import json
import logging
import os
import time
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Any
from uuid import uuid4

import asyncssh
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from inspector.errors import DomainError
from inspector.persistence.models import Audit

APP = logging.getLogger("inspector.operations.app")
SSH = logging.getLogger("inspector.operations.ssh")
_PENDING = "inspector.operation_logs.pending"
_scope: ContextVar[dict[str, str] | None] = ContextVar("ssh_log_scope", default=None)


def _write(logger: logging.Logger, event_name: str, **fields: Any) -> None:
    if not logger.handlers:
        return
    # Stable partition: retain the supplied order within each group, but put
    # machine identifiers (including future *_id / *_ids fields) after the
    # operator-facing fields. Both log files use this same formatter.
    ordered_fields = sorted(
        fields.items(),
        key=lambda item: item[0] in {"id", "ids"} or item[0].endswith(("_id", "_ids")),
    )
    # JSON-quoted scalar fields retain readable text and prevent line injection.
    message = " ".join(
        f"{key}={json.dumps(value[:4096] if isinstance(value, str) else value, ensure_ascii=True)}"
        for key, value in ordered_fields
        if value is not None
    )
    level = logging.WARNING if fields.get("outcome") == "failed" else logging.INFO
    logger.log(level, "%s %s", event_name, message)


@contextmanager
def configured_logs() -> Iterator[None]:
    directory = os.environ.get("INSPECTOR_OPERATION_LOG_DIR")
    if not directory:
        yield
        return
    root = Path(directory)
    # Require a pre-provisioned, private writable directory (not the web root).
    if not root.is_absolute() or not root.is_dir():
        raise RuntimeError("INSPECTOR_OPERATION_LOG_DIR must be an existing absolute directory")
    handlers: list[tuple[logging.Logger, RotatingFileHandler]] = []
    try:
        for logger, filename in ((APP, "monitor-app.log"), (SSH, "monitor-ssh.log")):
            if (root / filename).is_symlink():
                raise RuntimeError("Operation log files must not be symbolic links")
            handler = RotatingFileHandler(
                root / filename, maxBytes=10 * 1024 * 1024, backupCount=5, encoding="utf-8"
            )
            formatter = logging.Formatter(
                "%(asctime)sZ %(levelname)s %(message)s", "%Y-%m-%dT%H:%M:%S"
            )
            formatter.converter = time.gmtime
            handler.setFormatter(formatter)
            logger.setLevel(logging.INFO)
            logger.propagate = False
            logger.addHandler(handler)
            handlers.append((logger, handler))
        _write(APP, "application.start", outcome="success")
        yield
    finally:
        for logger, handler in handlers:
            logger.removeHandler(handler)
            handler.close()


def queue_config_change(session: AsyncSession, **fields: Any) -> None:
    if APP.handlers:
        session.info.setdefault(_PENDING, []).append(("configuration.entity", fields))


@event.listens_for(Session, "before_flush")
def _collect_audit(session: Session, _context: Any, _instances: Any) -> None:
    if not APP.handlers:
        return
    for row in session.new:
        if isinstance(row, Audit) and row.action.startswith(
            (
                "system.",
                "topology.",
                "inventory.",
                "settings.",
                "credential.",
                "host_trust.",
                "source_access.",
                "auth.account.",
            )
        ):
            session.info.setdefault(_PENDING, []).append(
                (
                    "configuration.audit",
                    dict(
                        action=row.action,
                        project_id=row.project_id,
                        actor_id=row.actor_user_id,
                        target_id=row.target_id,
                        outcome=row.outcome,
                    ),
                )
            )


@event.listens_for(Session, "after_commit")
def _committed(session: Session) -> None:
    for name, fields in session.info.pop(_PENDING, []):
        _write(APP, name, **fields)


@event.listens_for(Session, "after_rollback")
def _rolled_back(session: Session) -> None:
    session.info.pop(_PENDING, None)


@contextmanager
def ssh_scope(cause: str, **fields: str) -> Iterator[None]:
    token = _scope.set({"cause": cause, **fields})
    try:
        yield
    finally:
        _scope.reset(token)


def error_code(exc: BaseException) -> str:
    if isinstance(exc, DomainError):
        return exc.code
    if isinstance(exc, asyncio.CancelledError):
        return "CANCELLED"
    if isinstance(exc, (asyncssh.SFTPNoSuchFile, asyncssh.SFTPNoSuchPath)):
        return "SOURCE_NOT_FOUND"
    if isinstance(exc, asyncssh.SFTPPermissionDenied):
        return "SOURCE_PERMISSION_DENIED"
    if isinstance(exc, asyncssh.HostKeyNotVerifiable):
        return "HOST_KEY_CHANGED"
    if isinstance(exc, asyncssh.PermissionDenied):
        return "SSH_AUTH_FAILED"
    if isinstance(exc, asyncssh.ChannelOpenError):
        return "SSH_FORWARDING_DENIED"
    if isinstance(exc, TimeoutError):
        return "SSH_TIMEOUT"
    if isinstance(exc, asyncssh.SFTPError):
        return "SOURCE_READ_FAILED"
    return "SSH_CONNECT_FAILED"


def ssh_event(event_name: str, **fields: Any) -> None:
    _write(SSH, event_name, **((_scope.get() or {}) | fields))


@contextmanager
def ssh_preflight(cause: str, project_id: str, connection_id: str) -> Iterator[None]:
    """Record requests blocked before any SSH connection is attempted."""
    try:
        yield
    except DomainError as exc:
        ssh_event(
            "ssh.blocked",
            cause=cause,
            project_id=project_id,
            connection_id=connection_id,
            outcome="failed",
            error=exc.code,
            network_attempted=False,
        )
        raise


class SSHAttempt:
    def __init__(self, cause: str, target: Any, jump: Any) -> None:
        self.fields = (
            {"cause": cause}
            | (_scope.get() or {})
            | dict(
                attempt_id=str(uuid4()),
                host=target.host,
                port=target.port,
                jump_host=jump.host if jump else None,
                jump_port=jump.port if jump else None,
            )
        )
        if cause == "jump host authentication":
            self.fields["step"] = cause
        self.started = time.monotonic()

    def log(self, event_name: str, **fields: Any) -> None:
        _write(
            SSH,
            event_name,
            **self.fields,
            **fields,
            elapsed_ms=int((time.monotonic() - self.started) * 1000),
        )

    def connected(self) -> None:
        self.log("ssh.connected", outcome="success")


@contextmanager
def ssh_attempt(cause: str, target: Any, jump: Any) -> Iterator[SSHAttempt]:
    attempt = SSHAttempt(cause, target, jump)
    attempt.log("ssh.attempt", outcome="started")
    try:
        yield attempt
    except BaseException as exc:
        attempt.log(
            "ssh.finished",
            outcome="cancelled" if isinstance(exc, asyncio.CancelledError) else "failed",
            error=error_code(exc),
        )
        raise
    else:
        attempt.log("ssh.finished", outcome="success")
