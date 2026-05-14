"""Session and turn record schemas — Python mirror of the canonical TS
definitions in ``packages/shared/src/session.ts``.

Why these exist as a standalone module:

* The hook clients (TS, in ``packages/cli-hooks`` once that lands) and the
  FastAPI backend speak the same wire format. The TS file is canonical for
  shape and semantics; this module is the FastAPI-side enforcement.
* Keeping them in a dedicated module lets sibling agents (the one wiring
  ``main.py``, the one writing the SQLAlchemy ORM) import the Pydantic
  classes without pulling in DB code.

Parity with the TS module — verified by ``tests/test_session_schemas.py``:

* Enum literals match exactly (closed sets, lowercase snake_case).
* Default trigger settings match exactly (10 min idle, 50 min cumulative,
  turn-count disabled, manual slash command on).
* Timestamps must be timezone-aware UTC. We accept both ``Z`` and
  ``+00:00`` on input (Python's ``datetime.fromisoformat`` produces
  ``+00:00``) and serialize back as ``Z`` — this is what the desktop /
  mobile clients ship.
* UUID fields require canonical lowercase v4 — same regex as the TS side.

This module is import-side-effect-free.
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Annotated, Any, Literal, Optional

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_serializer,
    field_validator,
    model_validator,
)

# ---------------------------------------------------------------------------
# Enum literals
# ---------------------------------------------------------------------------

SessionSource = Literal["claude_code", "codex_cli"]
SessionPlatform = Literal["macos", "windows", "linux"]
SessionStatus = Literal["active", "idle", "ended"]

# Re-exported as tuples so non-pydantic code (the prompt-trigger worker,
# the migration writer) can iterate over the allowed values.
SESSION_SOURCES: tuple[SessionSource, ...] = ("claude_code", "codex_cli")
SESSION_PLATFORMS: tuple[SessionPlatform, ...] = ("macos", "windows", "linux")
SESSION_STATUSES: tuple[SessionStatus, ...] = ("active", "idle", "ended")

# ---------------------------------------------------------------------------
# Defaults — must equal DEFAULT_TRIGGER_SETTINGS in the TS module
# ---------------------------------------------------------------------------

DEFAULT_NO_ACTION_IDLE_MS: int = 10 * 60 * 1000  # 10 minutes
DEFAULT_CUMULATIVE_SESSION_MS: int = 50 * 60 * 1000  # 50 minutes
DEFAULT_TURN_COUNT_THRESHOLD: Optional[int] = None  # disabled per Seed
DEFAULT_MANUAL_SLASH_COMMAND_ENABLED: bool = True

# ---------------------------------------------------------------------------
# Validators / helpers
# ---------------------------------------------------------------------------

UUID_V4_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
)


def _validate_uuid_v4(value: Any) -> str:
    if not isinstance(value, str) or not UUID_V4_RE.match(value):
        raise ValueError("must be a uuid v4 string (lowercase canonical)")
    return value


def _coerce_utc(value: Any) -> datetime:
    """Accept either an aware datetime or an ISO 8601 string and return a
    UTC-aware datetime. Naive datetimes are rejected — clients always know
    their timezone, and silently inferring local time has burned us before."""
    if isinstance(value, datetime):
        if value.tzinfo is None:
            raise ValueError("datetime must be timezone-aware UTC")
        return value.astimezone(timezone.utc)
    if isinstance(value, str):
        # ``fromisoformat`` accepts ``+00:00`` natively. Map a trailing ``Z``
        # to that form so we accept the canonical wire format too.
        s = value
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(s)
        except ValueError as exc:
            raise ValueError(f"invalid ISO 8601 timestamp: {value}") from exc
        if dt.tzinfo is None:
            raise ValueError("timestamp must include timezone offset")
        return dt.astimezone(timezone.utc)
    raise ValueError("must be a datetime or ISO 8601 string")


def format_iso_utc(dt: datetime) -> str:
    """Canonical wire form: ``Z``-suffixed ISO 8601 UTC. Mirrors
    ``formatIsoUtc`` in the TS module (which uses ``Date.toISOString``)."""
    if dt.tzinfo is None:
        raise ValueError("datetime must be timezone-aware")
    iso = dt.astimezone(timezone.utc).isoformat()
    if iso.endswith("+00:00"):
        return iso[: -len("+00:00")] + "Z"
    return iso


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------


class _StrictModel(BaseModel):
    """Forbid unknown keys. The wire format is closed; a v2 client that
    invents a new field should either bump the route version or wait for
    the schema to grow."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class TriggerSettings(_StrictModel):
    """Settings that gate exercise_trigger emission. Defaults come from
    the Seed; clients may override per-session."""

    no_action_idle_ms: Annotated[
        int, Field(default=DEFAULT_NO_ACTION_IDLE_MS, ge=0)
    ]
    cumulative_session_ms: Annotated[
        int, Field(default=DEFAULT_CUMULATIVE_SESSION_MS, ge=0)
    ]
    turn_count_threshold: Annotated[
        Optional[int],
        Field(default=DEFAULT_TURN_COUNT_THRESHOLD, ge=1),
    ]
    """``None`` (the default) means turn-count trigger is disabled, per
    the Seed. A positive int enables it."""
    manual_slash_command_enabled: bool = Field(
        default=DEFAULT_MANUAL_SLASH_COMMAND_ENABLED
    )


def default_trigger_settings() -> TriggerSettings:
    """Helper for code that wants a fresh defaults instance (e.g. the ORM
    layer, when a SessionStartRequest omits triggerSettings)."""
    return TriggerSettings()


class CodingSessionRecord(_StrictModel):
    """The canonical server-side shape of a coding_session, as returned
    to clients via the API."""

    session_id: str
    user_id: str = Field(min_length=1)
    source: SessionSource
    client_version: str = Field(min_length=1, max_length=64)
    platform: SessionPlatform
    started_at: datetime
    ended_at: Optional[datetime] = None
    last_activity_at: datetime
    status: SessionStatus
    turn_count: int = Field(ge=0)
    cumulative_active_ms: int = Field(ge=0)
    trigger_settings: TriggerSettings
    workspace_label: Optional[str] = Field(default=None, min_length=1, max_length=128)

    @field_validator("session_id")
    @classmethod
    def _check_uuid(cls, v: Any) -> str:
        return _validate_uuid_v4(v)

    @field_validator("started_at", "last_activity_at", mode="before")
    @classmethod
    def _coerce_required_ts(cls, v: Any) -> datetime:
        return _coerce_utc(v)

    @field_validator("ended_at", mode="before")
    @classmethod
    def _coerce_optional_ts(cls, v: Any) -> Optional[datetime]:
        if v is None:
            return None
        return _coerce_utc(v)

    @field_serializer("started_at", "last_activity_at")
    def _ser_ts(self, v: datetime) -> str:
        return format_iso_utc(v)

    @field_serializer("ended_at")
    def _ser_optional_ts(self, v: Optional[datetime]) -> Optional[str]:
        return None if v is None else format_iso_utc(v)

    @model_validator(mode="after")
    def _check_status_ended_consistency(self) -> "CodingSessionRecord":
        if self.status == "ended" and self.ended_at is None:
            raise ValueError("ended_at must be set when status is 'ended'")
        if self.status != "ended" and self.ended_at is not None:
            raise ValueError("status must be 'ended' when ended_at is set")
        if self.ended_at is not None and self.ended_at < self.started_at:
            raise ValueError("ended_at must be >= started_at")
        return self


class TurnRecord(_StrictModel):
    """A single user→assistant exchange inside a coding_session.

    Body content is *never* persisted: the hook adapter strips prompt and
    response text before posting, and this schema does not even have
    fields for them. We track only counts and timestamps.
    """

    turn_id: str
    session_id: str
    turn_index: int = Field(ge=0)
    started_at: datetime
    ended_at: Optional[datetime] = None
    duration_ms: Optional[int] = Field(default=None, ge=0)
    tool_call_count: int = Field(default=0, ge=0)
    model: Optional[str] = Field(default=None, min_length=1, max_length=128)

    @field_validator("turn_id", "session_id")
    @classmethod
    def _check_uuid(cls, v: Any) -> str:
        return _validate_uuid_v4(v)

    @field_validator("started_at", mode="before")
    @classmethod
    def _coerce_started(cls, v: Any) -> datetime:
        return _coerce_utc(v)

    @field_validator("ended_at", mode="before")
    @classmethod
    def _coerce_ended(cls, v: Any) -> Optional[datetime]:
        if v is None:
            return None
        return _coerce_utc(v)

    @field_serializer("started_at")
    def _ser_started(self, v: datetime) -> str:
        return format_iso_utc(v)

    @field_serializer("ended_at")
    def _ser_ended(self, v: Optional[datetime]) -> Optional[str]:
        return None if v is None else format_iso_utc(v)

    @model_validator(mode="after")
    def _check_duration_consistency(self) -> "TurnRecord":
        if self.ended_at is not None:
            if self.ended_at < self.started_at:
                raise ValueError("ended_at must be >= started_at")
            if self.duration_ms is not None:
                expected = int(
                    (self.ended_at - self.started_at).total_seconds() * 1000
                )
                if self.duration_ms != expected:
                    raise ValueError(
                        f"duration_ms must equal ended_at - started_at (expected {expected})"
                    )
        elif self.duration_ms is not None:
            raise ValueError("duration_ms must be null while ended_at is null")
        return self


# ---------------------------------------------------------------------------
# Hook client → backend submission payloads
# ---------------------------------------------------------------------------


class SessionStartRequest(_StrictModel):
    """Body for POST /v1/sessions. ``user_id`` is filled from the auth
    context server-side, so clients never set it."""

    session_id: str
    source: SessionSource
    client_version: str = Field(min_length=1, max_length=64)
    platform: SessionPlatform
    started_at: datetime
    trigger_settings: Optional[TriggerSettings] = None
    workspace_label: Optional[str] = Field(default=None, min_length=1, max_length=128)

    @field_validator("session_id")
    @classmethod
    def _check_uuid(cls, v: Any) -> str:
        return _validate_uuid_v4(v)

    @field_validator("started_at", mode="before")
    @classmethod
    def _coerce_started(cls, v: Any) -> datetime:
        return _coerce_utc(v)


class SessionHeartbeatRequest(_StrictModel):
    """Body for PATCH /v1/sessions/{session_id}. ``status`` lets the
    client report idle without ending the session."""

    last_activity_at: datetime
    status: SessionStatus
    turn_count: Optional[int] = Field(default=None, ge=0)
    cumulative_active_ms: Optional[int] = Field(default=None, ge=0)

    @field_validator("last_activity_at", mode="before")
    @classmethod
    def _coerce_last(cls, v: Any) -> datetime:
        return _coerce_utc(v)

    @model_validator(mode="after")
    def _no_ended_via_heartbeat(self) -> "SessionHeartbeatRequest":
        # ``ended`` belongs to /end, not /heartbeat. Keeping these distinct
        # avoids ambiguity when a heartbeat lands after /end.
        if self.status == "ended":
            raise ValueError(
                "use POST /v1/sessions/{session_id}/end to mark a session ended"
            )
        return self


class SessionEndRequest(_StrictModel):
    ended_at: datetime

    @field_validator("ended_at", mode="before")
    @classmethod
    def _coerce_ended(cls, v: Any) -> datetime:
        return _coerce_utc(v)


class TurnRecordRequest(_StrictModel):
    """Body for POST /v1/sessions/{session_id}/turns."""

    turn_id: str
    turn_index: int = Field(ge=0)
    started_at: datetime
    ended_at: Optional[datetime] = None
    tool_call_count: int = Field(default=0, ge=0)
    model: Optional[str] = Field(default=None, min_length=1, max_length=128)

    @field_validator("turn_id")
    @classmethod
    def _check_uuid(cls, v: Any) -> str:
        return _validate_uuid_v4(v)

    @field_validator("started_at", mode="before")
    @classmethod
    def _coerce_started(cls, v: Any) -> datetime:
        return _coerce_utc(v)

    @field_validator("ended_at", mode="before")
    @classmethod
    def _coerce_ended(cls, v: Any) -> Optional[datetime]:
        if v is None:
            return None
        return _coerce_utc(v)

    @model_validator(mode="after")
    def _check_order(self) -> "TurnRecordRequest":
        if self.ended_at is not None and self.ended_at < self.started_at:
            raise ValueError("ended_at must be >= started_at")
        return self


__all__ = [
    "CodingSessionRecord",
    "DEFAULT_CUMULATIVE_SESSION_MS",
    "DEFAULT_MANUAL_SLASH_COMMAND_ENABLED",
    "DEFAULT_NO_ACTION_IDLE_MS",
    "DEFAULT_TURN_COUNT_THRESHOLD",
    "SESSION_PLATFORMS",
    "SESSION_SOURCES",
    "SESSION_STATUSES",
    "SessionEndRequest",
    "SessionHeartbeatRequest",
    "SessionPlatform",
    "SessionSource",
    "SessionStartRequest",
    "SessionStatus",
    "TriggerSettings",
    "TurnRecord",
    "TurnRecordRequest",
    "default_trigger_settings",
    "format_iso_utc",
]
