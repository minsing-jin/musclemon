from datetime import datetime, timezone

import pytest
from pydantic import ValidationError

from musclemon_shared import CodingSession, TriggerSettings, Turn

SESSION_ID = "550e8400-e29b-41d4-a716-446655440000"
TURN_ID = "6f9619ff-8b86-4d01-b42d-00cf4fc964ff"
STARTED_AT = datetime(2026, 1, 1, 12, 0, tzinfo=timezone.utc)
LAST_ACTIVITY_AT = datetime(2026, 1, 1, 12, 5, tzinfo=timezone.utc)


def build_session(**overrides) -> CodingSession:
    data = {
        "session_id": SESSION_ID,
        "user_id": "local",
        "agent_type": "codex_cli",
        "agent_version": "codex-cli@0.1.0",
        "host_id": "host-hash",
        "started_at": STARTED_AT,
        "last_activity_at": LAST_ACTIVITY_AT,
    }
    data.update(overrides)
    return CodingSession(**data)


def build_turn(**overrides) -> Turn:
    data = {
        "turn_id": TURN_ID,
        "session_id": SESSION_ID,
        "turn_index": 0,
        "role": "user",
        "started_at": STARTED_AT,
    }
    data.update(overrides)
    return Turn(**data)


def test_default_trigger_settings_match_constraint():
    settings = TriggerSettings()

    assert settings.no_action_seconds == 600
    assert settings.cumulative_seconds == 3000
    assert settings.turn_count_threshold is None
    assert settings.manual_enabled is True


def test_valid_session_round_trip():
    session = build_session()

    restored = CodingSession.model_validate_json(session.model_dump_json())

    assert restored == session


def test_session_rejects_naive_datetime():
    with pytest.raises(ValidationError):
        build_session(started_at=datetime(2026, 1, 1, 12, 0))


def test_session_rejects_last_activity_before_start():
    with pytest.raises(ValidationError):
        build_session(last_activity_at=datetime(2026, 1, 1, 11, 59, tzinfo=timezone.utc))


def test_session_ended_requires_ended_at():
    with pytest.raises(ValidationError):
        build_session(idle_state="ended")


def test_turn_tool_role_requires_tool_name():
    with pytest.raises(ValidationError):
        build_turn(role="tool")

    with pytest.raises(ValidationError):
        build_turn(role="user", tool_name="read_file")


def test_turn_prompt_hash_format():
    with pytest.raises(ValidationError):
        build_turn(prompt_hash="z" * 64)

    with pytest.raises(ValidationError):
        build_turn(prompt_hash="a" * 63)

    turn = build_turn(prompt_hash="a" * 64)

    assert turn.prompt_hash == "a" * 64


def test_agent_metadata_size_limits():
    with pytest.raises(ValidationError):
        build_session(agent_metadata={f"k{i}": "v" for i in range(33)})

    with pytest.raises(ValidationError):
        build_turn(agent_metadata={"key": "x" * 257})
