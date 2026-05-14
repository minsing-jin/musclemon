"""Session/turn HTTP endpoints for CLI hook clients.

Implements the wire protocol Claude Code and Codex CLI hook adapters use to
open / heartbeat / end ``coding_session`` rows and post ``turn_record`` rows
during a session. The Pydantic request/response shapes live in
``app.session_schemas`` (canonical TS definitions in
``packages/shared/src/session.ts``); this module is the FastAPI surface and
the SQLAlchemy persistence layer.

Why this module is self-contained — same pattern as ``app.snooze``:

* It carries its own SQLAlchemy declarative base. The parent ``main.py``
  either shares a single base across modules or calls
  ``sessions_metadata.create_all(bind=engine)`` to create the tables.
* It exposes ``get_db`` and ``get_current_user_id`` as override hooks so
  tests and the parent app can inject real implementations.
* It is import-side-effect-free.

Endpoint surface (prefix ``/v1/sessions``):

* ``POST   /``                       — open a coding_session
* ``GET    /{session_id}``           — read the canonical record
* ``PATCH  /{session_id}``           — heartbeat (last_activity_at, status,
                                       turn_count, cumulative_active_ms)
* ``POST   /{session_id}/end``       — mark the session ended
* ``POST   /{session_id}/turns``     — record a single turn
* ``GET    /{session_id}/turns``     — list turns ordered by ``turn_index``

Ownership: the user id pulled from auth is the only access control. A
session that exists but belongs to a different user looks like 404 — we
deliberately do not leak existence across users.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated, Iterator, List, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    String,
    select,
)
from sqlalchemy.orm import (
    DeclarativeBase,
    Mapped,
    Session,
    mapped_column,
    relationship,
)

from app.session_schemas import (
    CodingSessionRecord,
    SessionEndRequest,
    SessionHeartbeatRequest,
    SessionStartRequest,
    TurnRecord,
    TurnRecordRequest,
    default_trigger_settings,
)


# ---------------------------------------------------------------------------
# Declarative base + ORM models
# ---------------------------------------------------------------------------


class SessionsBase(DeclarativeBase):
    """Local declarative base — see ``app.snooze`` for the same integration
    pattern. Parent app should either share a base across modules or call
    ``sessions_metadata.create_all(bind=engine)``.
    """


sessions_metadata = SessionsBase.metadata


class CodingSession(SessionsBase):
    """One row per ``coding_session``. ``trigger_settings`` is flattened to
    typed columns rather than JSON so heartbeat queries stay simple and
    Postgres can index them later if we need to.
    """

    __tablename__ = "coding_sessions"

    session_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    source: Mapped[str] = mapped_column(String(32), nullable=False)
    client_version: Mapped[str] = mapped_column(String(64), nullable=False)
    platform: Mapped[str] = mapped_column(String(16), nullable=False)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ended_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_activity_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    turn_count: Mapped[int] = mapped_column(Integer, nullable=False)
    cumulative_active_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)

    # Flattened TriggerSettings.
    trigger_no_action_idle_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    trigger_cumulative_session_ms: Mapped[int] = mapped_column(
        BigInteger, nullable=False
    )
    trigger_turn_count_threshold: Mapped[Optional[int]] = mapped_column(
        Integer, nullable=True
    )
    trigger_manual_slash_command_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False
    )

    workspace_label: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)

    turns: Mapped[List["Turn"]] = relationship(
        back_populates="session", cascade="all, delete-orphan"
    )


class Turn(SessionsBase):
    """One row per ``turn_record``. Body content is never persisted — the
    schema doesn't even have fields for it."""

    __tablename__ = "turn_records"

    turn_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    session_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("coding_sessions.session_id"),
        index=True,
        nullable=False,
    )
    turn_index: Mapped[int] = mapped_column(Integer, nullable=False)
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    ended_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    duration_ms: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    tool_call_count: Mapped[int] = mapped_column(Integer, nullable=False)
    model: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)

    session: Mapped[CodingSession] = relationship(back_populates="turns")


# ---------------------------------------------------------------------------
# Dependency hooks — parent app overrides via ``app.dependency_overrides``.
# ---------------------------------------------------------------------------


def get_db() -> Iterator[Session]:  # pragma: no cover - placeholder
    raise NotImplementedError(
        "sessions.get_db must be overridden via app.dependency_overrides "
        "before the sessions router is used."
    )


def get_current_user_id() -> str:  # pragma: no cover - placeholder
    raise NotImplementedError(
        "sessions.get_current_user_id must be overridden via "
        "app.dependency_overrides before the sessions router is used."
    )


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _as_utc(dt: Optional[datetime]) -> Optional[datetime]:
    """Normalize a possibly-naive datetime to a UTC-aware one.

    SQLite drops tzinfo even on ``DateTime(timezone=True)`` columns. We
    always store UTC, so a naive value read back is safe to relabel as
    UTC. Postgres returns aware datetimes natively, so the relabel is a
    no-op there.
    """
    if dt is None or dt.tzinfo is not None:
        return dt
    return dt.replace(tzinfo=timezone.utc)


def _to_session_record(s: CodingSession) -> CodingSessionRecord:
    """ORM row → wire-form Pydantic model. Goes through ``model_validate``
    so the cross-field invariants (``status``/``ended_at`` consistency)
    and serializer rules apply on the way out too — defense in depth
    against drift between persistence and the wire schema.
    """
    return CodingSessionRecord.model_validate(
        {
            "session_id": s.session_id,
            "user_id": s.user_id,
            "source": s.source,
            "client_version": s.client_version,
            "platform": s.platform,
            "started_at": _as_utc(s.started_at),
            "ended_at": _as_utc(s.ended_at),
            "last_activity_at": _as_utc(s.last_activity_at),
            "status": s.status,
            "turn_count": s.turn_count,
            "cumulative_active_ms": s.cumulative_active_ms,
            "trigger_settings": {
                "no_action_idle_ms": s.trigger_no_action_idle_ms,
                "cumulative_session_ms": s.trigger_cumulative_session_ms,
                "turn_count_threshold": s.trigger_turn_count_threshold,
                "manual_slash_command_enabled": s.trigger_manual_slash_command_enabled,
            },
            "workspace_label": s.workspace_label,
        }
    )


def _to_turn_record(t: Turn) -> TurnRecord:
    return TurnRecord.model_validate(
        {
            "turn_id": t.turn_id,
            "session_id": t.session_id,
            "turn_index": t.turn_index,
            "started_at": _as_utc(t.started_at),
            "ended_at": _as_utc(t.ended_at),
            "duration_ms": t.duration_ms,
            "tool_call_count": t.tool_call_count,
            "model": t.model,
        }
    )


def _load_owned_session(
    db: Session, session_id: str, user_id: str
) -> CodingSession:
    """404 for both unknown and not-owned. Surfacing "exists but not yours"
    leaks information across users — the desktop client and the CLI hook
    only ever ask about their own sessions, so the indistinguishability
    is fine for the UX too.
    """
    s = db.get(CodingSession, session_id)
    if s is None or s.user_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="session not found"
        )
    return s


# ---------------------------------------------------------------------------
# Router
# ---------------------------------------------------------------------------


router = APIRouter(prefix="/v1/sessions", tags=["sessions"])

DbDep = Annotated[Session, Depends(get_db)]
UserIdDep = Annotated[str, Depends(get_current_user_id)]


@router.post(
    "",
    response_model=CodingSessionRecord,
    status_code=status.HTTP_201_CREATED,
)
def create_session(
    payload: SessionStartRequest, db: DbDep, user_id: UserIdDep
) -> CodingSessionRecord:
    """Open a new coding_session. ``user_id`` is taken from auth — the
    request schema forbids the field, so a tampered client gets 422.
    """
    if db.get(CodingSession, payload.session_id) is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"session_id already exists: {payload.session_id}",
        )
    triggers = payload.trigger_settings or default_trigger_settings()
    started = payload.started_at  # Pydantic already coerced to UTC-aware.
    s = CodingSession(
        session_id=payload.session_id,
        user_id=user_id,
        source=payload.source,
        client_version=payload.client_version,
        platform=payload.platform,
        started_at=started,
        ended_at=None,
        # New session: nothing has happened yet, so last_activity == started.
        last_activity_at=started,
        status="active",
        turn_count=0,
        cumulative_active_ms=0,
        trigger_no_action_idle_ms=triggers.no_action_idle_ms,
        trigger_cumulative_session_ms=triggers.cumulative_session_ms,
        trigger_turn_count_threshold=triggers.turn_count_threshold,
        trigger_manual_slash_command_enabled=triggers.manual_slash_command_enabled,
        workspace_label=payload.workspace_label,
    )
    db.add(s)
    db.commit()
    db.refresh(s)
    return _to_session_record(s)


@router.get("/{session_id}", response_model=CodingSessionRecord)
def read_session(
    session_id: str, db: DbDep, user_id: UserIdDep
) -> CodingSessionRecord:
    return _to_session_record(_load_owned_session(db, session_id, user_id))


@router.patch("/{session_id}", response_model=CodingSessionRecord)
def heartbeat_session(
    session_id: str,
    payload: SessionHeartbeatRequest,
    db: DbDep,
    user_id: UserIdDep,
) -> CodingSessionRecord:
    """Apply a heartbeat. The schema already forbids ``status='ended'`` —
    sessions transition to ``ended`` only via ``/end``. Heartbeats on
    already-ended sessions are a 409 (clients that reach this state have
    raced or recovered from the wrong checkpoint).
    """
    s = _load_owned_session(db, session_id, user_id)
    if s.status == "ended":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="session already ended",
        )
    started = _as_utc(s.started_at)
    if started is not None and payload.last_activity_at < started:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="last_activity_at must be >= started_at",
        )
    s.last_activity_at = payload.last_activity_at
    s.status = payload.status
    if payload.turn_count is not None:
        s.turn_count = payload.turn_count
    if payload.cumulative_active_ms is not None:
        s.cumulative_active_ms = payload.cumulative_active_ms
    db.commit()
    db.refresh(s)
    return _to_session_record(s)


@router.post("/{session_id}/end", response_model=CodingSessionRecord)
def end_session(
    session_id: str,
    payload: SessionEndRequest,
    db: DbDep,
    user_id: UserIdDep,
) -> CodingSessionRecord:
    """Mark a session ended. Idempotent if the same ``ended_at`` is
    re-posted (network retry); 409 if a different ``ended_at`` would
    overwrite an existing close.
    """
    s = _load_owned_session(db, session_id, user_id)
    started = _as_utc(s.started_at)
    if started is not None and payload.ended_at < started:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="ended_at must be >= started_at",
        )
    if s.status == "ended":
        existing_ended = _as_utc(s.ended_at)
        if existing_ended != payload.ended_at:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="session already ended at a different time",
            )
        return _to_session_record(s)
    s.status = "ended"
    s.ended_at = payload.ended_at
    last = _as_utc(s.last_activity_at)
    if last is None or last < payload.ended_at:
        # ``ended_at`` is the latest known activity; bump last_activity to
        # match so the client UI shows a coherent timeline.
        s.last_activity_at = payload.ended_at
    db.commit()
    db.refresh(s)
    return _to_session_record(s)


@router.post(
    "/{session_id}/turns",
    response_model=TurnRecord,
    status_code=status.HTTP_201_CREATED,
)
def create_turn(
    session_id: str,
    payload: TurnRecordRequest,
    db: DbDep,
    user_id: UserIdDep,
) -> TurnRecord:
    """Record a single turn. ``duration_ms`` is computed server-side from
    ``ended_at - started_at`` (when ``ended_at`` is set) so client clock
    skew can't desync it from the timestamps.
    """
    _load_owned_session(db, session_id, user_id)  # 404 covers both cases.

    if db.get(Turn, payload.turn_id) is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"turn_id already exists: {payload.turn_id}",
        )

    duration_ms: Optional[int] = None
    if payload.ended_at is not None:
        duration_ms = int(
            (payload.ended_at - payload.started_at).total_seconds() * 1000
        )

    t = Turn(
        turn_id=payload.turn_id,
        session_id=session_id,
        turn_index=payload.turn_index,
        started_at=payload.started_at,
        ended_at=payload.ended_at,
        duration_ms=duration_ms,
        tool_call_count=payload.tool_call_count,
        model=payload.model,
    )
    db.add(t)
    db.commit()
    db.refresh(t)
    return _to_turn_record(t)


@router.get("/{session_id}/turns", response_model=List[TurnRecord])
def list_turns(
    session_id: str, db: DbDep, user_id: UserIdDep
) -> List[TurnRecord]:
    _load_owned_session(db, session_id, user_id)
    rows = (
        db.execute(
            select(Turn)
            .where(Turn.session_id == session_id)
            .order_by(Turn.turn_index)
        )
        .scalars()
        .all()
    )
    return [_to_turn_record(r) for r in rows]


__all__ = [
    "CodingSession",
    "SessionsBase",
    "Turn",
    "create_session",
    "create_turn",
    "end_session",
    "get_current_user_id",
    "get_db",
    "heartbeat_session",
    "list_turns",
    "read_session",
    "router",
    "sessions_metadata",
]
