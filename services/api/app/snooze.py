"""Snooze endpoints for exercise prompts.

Implements Seed AC 3: a user can snooze prompts for 5 minutes or disable
prompts for the current coding_session.

This module is intentionally self-contained:

* It defines its own SQLAlchemy ``Base`` and model. A sibling agent wiring
  the main ``services/api/app/main.py`` should ``include_router`` the router
  exposed below and merge ``Base.metadata`` into their main metadata (see
  ``snooze_metadata`` and ``SnoozeBase`` for the integration handles).
* It exposes a ``get_db`` dependency override hook so the parent app can
  inject its real session factory.
* It is import-side-effect-free: importing the module does not open any
  database connections.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Annotated, Callable, Iterator, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import DateTime, String
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

# Default snooze window — must match packages/shared/src/snooze.ts.
DEFAULT_SNOOZE_SECONDS = 5 * 60


class SnoozeBase(DeclarativeBase):
    """Local declarative base. The main app should either share one base
    across modules or call ``snooze_metadata.create_all(bind=engine)`` to
    create the snooze table alongside its own."""


snooze_metadata = SnoozeBase.metadata


class PromptSuppression(SnoozeBase):
    """Per-user snooze / session-disable record.

    A single row per user keeps the model simple — a user has at most one
    active snooze deadline and at most one ``disabled_for_session_id`` at a
    time. Both fields may be NULL.
    """

    __tablename__ = "prompt_suppressions"

    user_id: Mapped[str] = mapped_column(String, primary_key=True)
    snoozed_until: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    disabled_for_session_id: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
    )


# ---------------------------------------------------------------------------
# Dependency hooks. The parent app overrides these via
# ``app.dependency_overrides[snooze.get_db] = real_get_db`` and
# ``app.dependency_overrides[snooze.get_current_user_id] = real_auth_dep``.
# ---------------------------------------------------------------------------


def get_db() -> Iterator[Session]:  # pragma: no cover - placeholder
    """Placeholder DB dependency. Parent app must override with a real
    session factory bound to its engine."""
    raise NotImplementedError(
        "snooze.get_db must be overridden via app.dependency_overrides "
        "before the snooze router is used."
    )


def get_current_user_id() -> str:  # pragma: no cover - placeholder
    """Placeholder auth dependency. Parent app must override to return the
    authenticated user's id from the request context."""
    raise NotImplementedError(
        "snooze.get_current_user_id must be overridden via "
        "app.dependency_overrides before the snooze router is used."
    )


# ---------------------------------------------------------------------------
# Pydantic models
# ---------------------------------------------------------------------------


class SnoozeRequest(BaseModel):
    """Request payload for POST /snooze.

    ``duration_seconds`` defaults to 300 (5 minutes per Seed AC 3) and is
    capped at 24 hours to keep bad inputs from looking like a permanent
    disable. Disabling for the whole session uses the dedicated endpoint.
    """

    duration_seconds: int = Field(default=DEFAULT_SNOOZE_SECONDS, ge=1, le=24 * 60 * 60)


class DisableSessionRequest(BaseModel):
    session_id: str = Field(min_length=1, max_length=128)


class SuppressionState(BaseModel):
    snoozed_until: Optional[datetime] = None
    disabled_for_session_id: Optional[str] = None
    server_time: datetime
    seconds_remaining: Optional[int] = None
    """Convenience for clients: snoozed_until - server_time in whole seconds,
    or None if no active snooze."""


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(dt: Optional[datetime]) -> Optional[datetime]:
    """Normalize a possibly-naive datetime to a UTC-aware one.

    SQLite drops tzinfo even when the column is declared with
    ``DateTime(timezone=True)``. We always store UTC, so a naive value read
    back is safe to relabel as UTC.
    """
    if dt is None or dt.tzinfo is not None:
        return dt
    return dt.replace(tzinfo=timezone.utc)


def _get_or_create(db: Session, user_id: str) -> PromptSuppression:
    row = db.get(PromptSuppression, user_id)
    if row is None:
        row = PromptSuppression(user_id=user_id)
        db.add(row)
    return row


def _to_state(row: PromptSuppression, now: Optional[datetime] = None) -> SuppressionState:
    server_time = now or _now()
    snoozed_until = _as_utc(row.snoozed_until)
    seconds_remaining: Optional[int] = None
    if snoozed_until is not None and snoozed_until > server_time:
        seconds_remaining = int((snoozed_until - server_time).total_seconds())
    elif snoozed_until is not None and snoozed_until <= server_time:
        # Treat past deadlines as no snooze for the response. Pruning
        # happens lazily on the next write to keep the read path cheap.
        snoozed_until = None
    return SuppressionState(
        snoozed_until=snoozed_until,
        disabled_for_session_id=row.disabled_for_session_id,
        server_time=server_time,
        seconds_remaining=seconds_remaining,
    )


def is_prompt_suppressed(
    db: Session,
    user_id: str,
    *,
    active_session_id: Optional[str] = None,
    now: Optional[datetime] = None,
) -> bool:
    """Public helper used by the prompt-trigger background worker to gate
    whether to dispatch a new exercise prompt to the user. Mirrors the
    ``shouldAllowPrompt`` semantics in the shared TS module."""
    row = db.get(PromptSuppression, user_id)
    if row is None:
        return False
    moment = now or _now()
    snoozed_until = _as_utc(row.snoozed_until)
    if snoozed_until is not None and snoozed_until > moment:
        return True
    if (
        row.disabled_for_session_id is not None
        and active_session_id is not None
        and row.disabled_for_session_id == active_session_id
    ):
        return True
    return False


# ---------------------------------------------------------------------------
# Router
# ---------------------------------------------------------------------------


router = APIRouter(prefix="/v1/prompts", tags=["prompts"])

DbDep = Annotated[Session, Depends(get_db)]
UserIdDep = Annotated[str, Depends(get_current_user_id)]


@router.get("/suppression", response_model=SuppressionState)
def read_suppression(db: DbDep, user_id: UserIdDep) -> SuppressionState:
    row = _get_or_create(db, user_id)
    db.commit()
    return _to_state(row)


@router.post("/snooze", response_model=SuppressionState, status_code=status.HTTP_200_OK)
def snooze_prompts(payload: SnoozeRequest, db: DbDep, user_id: UserIdDep) -> SuppressionState:
    now = _now()
    row = _get_or_create(db, user_id)
    row.snoozed_until = now + timedelta(seconds=payload.duration_seconds)
    row.updated_at = now
    db.commit()
    return _to_state(row, now=now)


@router.post(
    "/disable-session",
    response_model=SuppressionState,
    status_code=status.HTTP_200_OK,
)
def disable_for_session(
    payload: DisableSessionRequest, db: DbDep, user_id: UserIdDep
) -> SuppressionState:
    now = _now()
    row = _get_or_create(db, user_id)
    row.disabled_for_session_id = payload.session_id
    row.updated_at = now
    db.commit()
    return _to_state(row, now=now)


@router.delete("/suppression", response_model=SuppressionState)
def clear_suppression(db: DbDep, user_id: UserIdDep) -> SuppressionState:
    now = _now()
    row = _get_or_create(db, user_id)
    row.snoozed_until = None
    row.disabled_for_session_id = None
    row.updated_at = now
    db.commit()
    return _to_state(row, now=now)


@router.get("/suppression/decision")
def prompt_decision(
    db: DbDep,
    user_id: UserIdDep,
    active_session_id: Optional[str] = None,
) -> dict:
    """Server-side gate used by the prompt-trigger worker. Returns a small
    JSON object so non-Python clients (CLI hooks in TS, desktop in Rust)
    can call it without depending on the SQLAlchemy model.
    """
    row = db.get(PromptSuppression, user_id)
    if row is None:
        return {"allowed": True}
    now = _now()
    snoozed_until = _as_utc(row.snoozed_until)
    if snoozed_until is not None and snoozed_until > now:
        return {
            "allowed": False,
            "reason": "snoozed",
            "snoozed_until": snoozed_until.isoformat(),
        }
    if (
        row.disabled_for_session_id is not None
        and active_session_id is not None
        and row.disabled_for_session_id == active_session_id
    ):
        return {
            "allowed": False,
            "reason": "session_disabled",
            "session_id": active_session_id,
        }
    return {"allowed": True}


# Convenience for tests / parent app integration.
__all__ = [
    "DEFAULT_SNOOZE_SECONDS",
    "DisableSessionRequest",
    "PromptSuppression",
    "SnoozeBase",
    "SnoozeRequest",
    "SuppressionState",
    "get_current_user_id",
    "get_db",
    "is_prompt_suppressed",
    "router",
    "snooze_metadata",
]
