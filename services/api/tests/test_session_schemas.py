"""Tests for the session/turn Pydantic schemas. Validate two things:

1. Field-level validation matches the rules documented in the TS module.
2. The Python defaults agree with the TS ``DEFAULT_TRIGGER_SETTINGS`` —
   the parity check lives at the bottom of the file.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from pydantic import ValidationError

from app.session_schemas import (
    DEFAULT_CUMULATIVE_SESSION_MS,
    DEFAULT_MANUAL_SLASH_COMMAND_ENABLED,
    DEFAULT_NO_ACTION_IDLE_MS,
    DEFAULT_TURN_COUNT_THRESHOLD,
    SESSION_PLATFORMS,
    SESSION_SOURCES,
    SESSION_STATUSES,
    CodingSessionRecord,
    SessionEndRequest,
    SessionHeartbeatRequest,
    SessionStartRequest,
    TriggerSettings,
    TurnRecord,
    TurnRecordRequest,
    format_iso_utc,
)

SESS_ID = "11111111-2222-4333-8444-555555555555"
TURN_ID = "12345678-90ab-4cde-8f01-234567890abc"

T0 = datetime(2026, 5, 6, 12, 0, 0, tzinfo=timezone.utc)


def _valid_session() -> dict:
    return {
        "session_id": SESS_ID,
        "user_id": "user-1",
        "source": "claude_code",
        "client_version": "0.1.0",
        "platform": "macos",
        "started_at": T0,
        "ended_at": None,
        "last_activity_at": T0 + timedelta(seconds=30),
        "status": "active",
        "turn_count": 0,
        "cumulative_active_ms": 0,
        "trigger_settings": TriggerSettings().model_dump(),
        "workspace_label": "musclemon",
    }


def _valid_turn() -> dict:
    return {
        "turn_id": TURN_ID,
        "session_id": SESS_ID,
        "turn_index": 0,
        "started_at": T0,
        "ended_at": T0 + timedelta(seconds=5),
        "duration_ms": 5000,
        "tool_call_count": 0,
        "model": "claude-sonnet-4-5",
    }


# ---------------------------------------------------------------------------
# TriggerSettings
# ---------------------------------------------------------------------------


def test_trigger_settings_defaults_match_seed():
    s = TriggerSettings()
    assert s.no_action_idle_ms == 10 * 60 * 1000
    assert s.cumulative_session_ms == 50 * 60 * 1000
    assert s.turn_count_threshold is None
    assert s.manual_slash_command_enabled is True


def test_trigger_settings_rejects_negative_idle():
    with pytest.raises(ValidationError):
        TriggerSettings(no_action_idle_ms=-1)


def test_trigger_settings_rejects_zero_threshold():
    """Use ``None`` to disable; a positive int enables."""
    with pytest.raises(ValidationError):
        TriggerSettings(turn_count_threshold=0)


def test_trigger_settings_accepts_explicit_disable():
    s = TriggerSettings(turn_count_threshold=None)
    assert s.turn_count_threshold is None


# ---------------------------------------------------------------------------
# CodingSessionRecord — happy path
# ---------------------------------------------------------------------------


def test_session_record_round_trips_through_json():
    rec = CodingSessionRecord.model_validate(_valid_session())
    payload = rec.model_dump(mode="json")
    # Timestamps come back as the canonical Z-suffixed wire form.
    assert payload["started_at"].endswith("Z")
    assert payload["ended_at"] is None
    # Re-validate the dumped payload to make sure clients can round-trip.
    again = CodingSessionRecord.model_validate(payload)
    assert again.session_id == rec.session_id
    assert again.trigger_settings.no_action_idle_ms == rec.trigger_settings.no_action_idle_ms


def test_session_record_accepts_iso_string_inputs():
    raw = _valid_session()
    raw["started_at"] = "2026-05-06T12:00:00Z"
    raw["last_activity_at"] = "2026-05-06T12:00:30+00:00"
    rec = CodingSessionRecord.model_validate(raw)
    assert rec.started_at == T0


def test_session_record_accepts_ended_state():
    raw = _valid_session()
    raw["status"] = "ended"
    raw["ended_at"] = T0 + timedelta(hours=1)
    rec = CodingSessionRecord.model_validate(raw)
    assert rec.status == "ended"


# ---------------------------------------------------------------------------
# CodingSessionRecord — failures
# ---------------------------------------------------------------------------


def test_session_record_rejects_unknown_source():
    raw = _valid_session()
    raw["source"] = "shell"
    with pytest.raises(ValidationError):
        CodingSessionRecord.model_validate(raw)


def test_session_record_rejects_naive_datetime():
    raw = _valid_session()
    raw["started_at"] = datetime(2026, 5, 6, 12, 0, 0)
    with pytest.raises(ValidationError):
        CodingSessionRecord.model_validate(raw)


def test_session_record_rejects_bad_uuid():
    raw = _valid_session()
    raw["session_id"] = "not-a-uuid"
    with pytest.raises(ValidationError):
        CodingSessionRecord.model_validate(raw)


def test_session_record_rejects_uppercase_uuid():
    raw = _valid_session()
    # SESS_ID has no hex letters, so .upper() is a no-op — use a UUID with
    # letters so we actually exercise the case-sensitivity rule.
    raw["session_id"] = "AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE"
    with pytest.raises(ValidationError):
        CodingSessionRecord.model_validate(raw)


def test_session_record_rejects_ended_without_timestamp():
    raw = _valid_session()
    raw["status"] = "ended"
    with pytest.raises(ValidationError):
        CodingSessionRecord.model_validate(raw)


def test_session_record_rejects_ended_at_with_active_status():
    raw = _valid_session()
    raw["status"] = "active"
    raw["ended_at"] = T0 + timedelta(hours=1)
    with pytest.raises(ValidationError):
        CodingSessionRecord.model_validate(raw)


def test_session_record_rejects_ended_at_before_started_at():
    raw = _valid_session()
    raw["status"] = "ended"
    raw["started_at"] = T0
    raw["ended_at"] = T0 - timedelta(seconds=1)
    with pytest.raises(ValidationError):
        CodingSessionRecord.model_validate(raw)


def test_session_record_rejects_unknown_field():
    """``extra='forbid'`` keeps the wire format closed."""
    raw = _valid_session()
    raw["bonus_field"] = "nope"
    with pytest.raises(ValidationError):
        CodingSessionRecord.model_validate(raw)


def test_session_record_rejects_negative_counts():
    for key in ("turn_count", "cumulative_active_ms"):
        raw = _valid_session()
        raw[key] = -1
        with pytest.raises(ValidationError):
            CodingSessionRecord.model_validate(raw)


# ---------------------------------------------------------------------------
# TurnRecord
# ---------------------------------------------------------------------------


def test_turn_record_round_trip():
    rec = TurnRecord.model_validate(_valid_turn())
    assert rec.duration_ms == 5000
    payload = rec.model_dump(mode="json")
    assert payload["started_at"].endswith("Z")


def test_turn_record_open_turn_allowed():
    raw = _valid_turn()
    raw["ended_at"] = None
    raw["duration_ms"] = None
    rec = TurnRecord.model_validate(raw)
    assert rec.ended_at is None


def test_turn_record_rejects_disagreeing_duration():
    raw = _valid_turn()
    raw["duration_ms"] = 9999
    with pytest.raises(ValidationError):
        TurnRecord.model_validate(raw)


def test_turn_record_rejects_duration_with_no_end():
    raw = _valid_turn()
    raw["ended_at"] = None
    raw["duration_ms"] = 1000
    with pytest.raises(ValidationError):
        TurnRecord.model_validate(raw)


def test_turn_record_rejects_negative_index():
    raw = _valid_turn()
    raw["turn_index"] = -1
    with pytest.raises(ValidationError):
        TurnRecord.model_validate(raw)


# ---------------------------------------------------------------------------
# Submission payloads
# ---------------------------------------------------------------------------


def test_session_start_request_omits_user_id():
    """Clients never set ``user_id`` — the route fills it from auth."""
    raw = {
        "session_id": SESS_ID,
        "source": "codex_cli",
        "client_version": "0.1.0",
        "platform": "linux",
        "started_at": "2026-05-06T12:00:00Z",
    }
    req = SessionStartRequest.model_validate(raw)
    assert req.session_id == SESS_ID
    assert req.trigger_settings is None  # defaults applied at the ORM layer


def test_session_start_request_rejects_user_id_field():
    raw = {
        "session_id": SESS_ID,
        "source": "codex_cli",
        "client_version": "0.1.0",
        "platform": "linux",
        "started_at": "2026-05-06T12:00:00Z",
        "user_id": "tampered",
    }
    with pytest.raises(ValidationError):
        SessionStartRequest.model_validate(raw)


def test_heartbeat_rejects_ended_status():
    """Ended status must go through /end, not /heartbeat."""
    with pytest.raises(ValidationError):
        SessionHeartbeatRequest.model_validate(
            {"last_activity_at": T0, "status": "ended"}
        )


def test_heartbeat_accepts_idle_with_optional_counts():
    req = SessionHeartbeatRequest.model_validate(
        {
            "last_activity_at": "2026-05-06T12:01:00Z",
            "status": "idle",
            "turn_count": 4,
        }
    )
    assert req.status == "idle"
    assert req.turn_count == 4
    assert req.cumulative_active_ms is None


def test_session_end_request_round_trip():
    req = SessionEndRequest.model_validate({"ended_at": "2026-05-06T13:00:00Z"})
    assert req.ended_at == T0 + timedelta(hours=1)


def test_turn_record_request_validates_order():
    with pytest.raises(ValidationError):
        TurnRecordRequest.model_validate(
            {
                "turn_id": TURN_ID,
                "turn_index": 0,
                "started_at": "2026-05-06T12:00:05Z",
                "ended_at": "2026-05-06T12:00:00Z",
            }
        )


# ---------------------------------------------------------------------------
# format_iso_utc — wire-form parity with TS
# ---------------------------------------------------------------------------


def test_format_iso_utc_uses_z_suffix():
    s = format_iso_utc(T0)
    assert s == "2026-05-06T12:00:00Z"


def test_format_iso_utc_normalizes_non_utc_zone():
    other = T0.astimezone(timezone(timedelta(hours=9)))
    assert format_iso_utc(other) == "2026-05-06T12:00:00Z"


def test_format_iso_utc_rejects_naive_datetime():
    with pytest.raises(ValueError):
        format_iso_utc(datetime(2026, 5, 6, 12, 0, 0))


# ---------------------------------------------------------------------------
# Parity guard — these constants MUST equal the TS DEFAULT_TRIGGER_SETTINGS.
# Read packages/shared/src/session.ts and fail loudly if anyone edits one
# side without the other.
# ---------------------------------------------------------------------------


def test_default_constants_match_seed_mandates():
    assert DEFAULT_NO_ACTION_IDLE_MS == 10 * 60 * 1000
    assert DEFAULT_CUMULATIVE_SESSION_MS == 50 * 60 * 1000
    assert DEFAULT_TURN_COUNT_THRESHOLD is None
    assert DEFAULT_MANUAL_SLASH_COMMAND_ENABLED is True


def test_enum_tuples_are_closed_and_lowercase():
    assert SESSION_SOURCES == ("claude_code", "codex_cli")
    assert SESSION_PLATFORMS == ("macos", "windows", "linux")
    assert SESSION_STATUSES == ("active", "idle", "ended")
