"""Tests for the session/turn HTTP endpoints. Self-contained: spins up a
FastAPI app bound to an in-memory SQLite engine so the suite does not
depend on whatever ``main.py`` the sibling agent ends up writing.

These tests cover the persistence and ownership behavior of the routes —
the wire-level Pydantic validation is exercised in
``test_session_schemas.py``.
"""

from __future__ import annotations

import uuid
from typing import Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import sessions
from app.sessions import CodingSession, Turn, sessions_metadata


def _new_uuid() -> str:
    """``uuid4`` already produces lowercase canonical strings, which is
    what ``UUID_V4_RE`` requires."""
    return str(uuid.uuid4())


@pytest.fixture()
def client_factory():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    sessions_metadata.create_all(engine)
    TestSession = sessionmaker(bind=engine, autoflush=False, autocommit=False)

    current_user = {"id": "user-1"}

    def override_get_db() -> Iterator[Session]:
        db = TestSession()
        try:
            yield db
        finally:
            db.close()

    def override_get_user() -> str:
        return current_user["id"]

    app = FastAPI()
    app.include_router(sessions.router)
    app.dependency_overrides[sessions.get_db] = override_get_db
    app.dependency_overrides[sessions.get_current_user_id] = override_get_user

    client = TestClient(app)

    def factory(user_id: str = "user-1") -> TestClient:
        current_user["id"] = user_id
        return client

    factory.session_factory = TestSession  # type: ignore[attr-defined]
    factory.engine = engine  # type: ignore[attr-defined]
    return factory


# Fixed reference timestamp keeps cross-field assertions (started_at,
# last_activity_at, ended_at) easy to reason about.
T0 = "2026-05-06T12:00:00Z"


def _start_payload(session_id: str | None = None) -> dict:
    return {
        "session_id": session_id or _new_uuid(),
        "source": "claude_code",
        "client_version": "0.1.0",
        "platform": "macos",
        "started_at": T0,
        "workspace_label": "musclemon",
    }


# ---------------------------------------------------------------------------
# POST /v1/sessions
# ---------------------------------------------------------------------------


def test_create_session_returns_full_record_with_default_triggers(client_factory):
    client = client_factory()
    payload = _start_payload()
    resp = client.post("/v1/sessions", json=payload)
    assert resp.status_code == 201, resp.text
    body = resp.json()

    assert body["session_id"] == payload["session_id"]
    assert body["user_id"] == "user-1"  # filled from auth, not the body.
    assert body["source"] == "claude_code"
    assert body["status"] == "active"
    assert body["turn_count"] == 0
    assert body["cumulative_active_ms"] == 0
    assert body["ended_at"] is None
    # ``last_activity_at`` is initialized to ``started_at`` so trigger logic
    # has a coherent zero-point to count idle time from.
    assert body["last_activity_at"] == body["started_at"]
    assert body["started_at"].endswith("Z")  # canonical wire form
    # Defaults from the Seed are applied when triggerSettings is omitted.
    assert body["trigger_settings"]["no_action_idle_ms"] == 10 * 60 * 1000
    assert body["trigger_settings"]["cumulative_session_ms"] == 50 * 60 * 1000
    assert body["trigger_settings"]["turn_count_threshold"] is None
    assert body["trigger_settings"]["manual_slash_command_enabled"] is True


def test_create_session_persists_custom_trigger_settings(client_factory):
    client = client_factory()
    payload = _start_payload()
    payload["trigger_settings"] = {
        "no_action_idle_ms": 60_000,
        "cumulative_session_ms": 600_000,
        "turn_count_threshold": 25,
        "manual_slash_command_enabled": False,
    }
    body = client.post("/v1/sessions", json=payload).json()
    assert body["trigger_settings"]["no_action_idle_ms"] == 60_000
    assert body["trigger_settings"]["cumulative_session_ms"] == 600_000
    assert body["trigger_settings"]["turn_count_threshold"] == 25
    assert body["trigger_settings"]["manual_slash_command_enabled"] is False


def test_create_session_persists_to_database(client_factory):
    """Belt-and-braces: the ORM row should be readable directly, not just
    bounce off the response model.
    """
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)

    SessionLocal = client_factory.session_factory  # type: ignore[attr-defined]
    with SessionLocal() as s:
        row = s.get(CodingSession, payload["session_id"])
        assert row is not None
        assert row.user_id == "user-1"
        assert row.source == "claude_code"
        assert row.status == "active"


def test_create_session_rejects_user_id_field(client_factory):
    """``SessionStartRequest`` has ``extra='forbid'`` — clients cannot
    spoof the user via the body."""
    client = client_factory()
    payload = _start_payload()
    payload["user_id"] = "tampered"
    resp = client.post("/v1/sessions", json=payload)
    assert resp.status_code == 422


def test_create_session_rejects_bad_uuid(client_factory):
    client = client_factory()
    payload = _start_payload(session_id="not-a-uuid")
    resp = client.post("/v1/sessions", json=payload)
    assert resp.status_code == 422


def test_create_session_duplicate_id_conflicts(client_factory):
    client = client_factory()
    payload = _start_payload()
    assert client.post("/v1/sessions", json=payload).status_code == 201
    dup = client.post("/v1/sessions", json=payload)
    assert dup.status_code == 409


# ---------------------------------------------------------------------------
# GET /v1/sessions/{session_id}
# ---------------------------------------------------------------------------


def test_read_session_returns_record(client_factory):
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    body = client.get(f"/v1/sessions/{payload['session_id']}").json()
    assert body["session_id"] == payload["session_id"]
    assert body["user_id"] == "user-1"


def test_read_session_404_for_unknown_id(client_factory):
    client = client_factory()
    resp = client.get(f"/v1/sessions/{_new_uuid()}")
    assert resp.status_code == 404


def test_read_session_isolated_per_user(client_factory):
    """user-b cannot see user-a's session — it looks like 404, not 403,
    so we don't leak existence.
    """
    a = client_factory("user-a")
    payload = _start_payload()
    assert a.post("/v1/sessions", json=payload).status_code == 201

    b = client_factory("user-b")
    resp = b.get(f"/v1/sessions/{payload['session_id']}")
    assert resp.status_code == 404


# ---------------------------------------------------------------------------
# PATCH /v1/sessions/{session_id} (heartbeat)
# ---------------------------------------------------------------------------


def test_heartbeat_updates_last_activity_and_counts(client_factory):
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)

    resp = client.patch(
        f"/v1/sessions/{payload['session_id']}",
        json={
            "last_activity_at": "2026-05-06T12:05:00Z",
            "status": "active",
            "turn_count": 3,
            "cumulative_active_ms": 300_000,
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["last_activity_at"] == "2026-05-06T12:05:00Z"
    assert body["turn_count"] == 3
    assert body["cumulative_active_ms"] == 300_000
    assert body["status"] == "active"


def test_heartbeat_can_mark_idle(client_factory):
    """Idle status is set via heartbeat (not via /end)."""
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    body = client.patch(
        f"/v1/sessions/{payload['session_id']}",
        json={"last_activity_at": "2026-05-06T12:10:00Z", "status": "idle"},
    ).json()
    assert body["status"] == "idle"


def test_heartbeat_omitting_counts_leaves_them_unchanged(client_factory):
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    # First patch sets counts.
    client.patch(
        f"/v1/sessions/{payload['session_id']}",
        json={
            "last_activity_at": "2026-05-06T12:05:00Z",
            "status": "active",
            "turn_count": 5,
            "cumulative_active_ms": 1234,
        },
    )
    # Second patch omits the optional counts — they must persist.
    body = client.patch(
        f"/v1/sessions/{payload['session_id']}",
        json={"last_activity_at": "2026-05-06T12:06:00Z", "status": "active"},
    ).json()
    assert body["turn_count"] == 5
    assert body["cumulative_active_ms"] == 1234


def test_heartbeat_rejects_ended_status(client_factory):
    """The schema rejects status='ended' on heartbeat — that goes through
    /end, which keeps the two transitions unambiguous.
    """
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    resp = client.patch(
        f"/v1/sessions/{payload['session_id']}",
        json={"last_activity_at": "2026-05-06T12:10:00Z", "status": "ended"},
    )
    assert resp.status_code == 422


def test_heartbeat_after_end_conflicts(client_factory):
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    client.post(
        f"/v1/sessions/{payload['session_id']}/end",
        json={"ended_at": "2026-05-06T13:00:00Z"},
    )
    resp = client.patch(
        f"/v1/sessions/{payload['session_id']}",
        json={"last_activity_at": "2026-05-06T13:30:00Z", "status": "active"},
    )
    assert resp.status_code == 409


def test_heartbeat_rejects_activity_before_start(client_factory):
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    resp = client.patch(
        f"/v1/sessions/{payload['session_id']}",
        json={"last_activity_at": "2026-05-06T11:00:00Z", "status": "active"},
    )
    assert resp.status_code == 422


def test_heartbeat_404_for_other_user(client_factory):
    a = client_factory("user-a")
    payload = _start_payload()
    a.post("/v1/sessions", json=payload)

    b = client_factory("user-b")
    resp = b.patch(
        f"/v1/sessions/{payload['session_id']}",
        json={"last_activity_at": "2026-05-06T12:05:00Z", "status": "active"},
    )
    assert resp.status_code == 404


# ---------------------------------------------------------------------------
# POST /v1/sessions/{session_id}/end
# ---------------------------------------------------------------------------


def test_end_marks_session_ended(client_factory):
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    resp = client.post(
        f"/v1/sessions/{payload['session_id']}/end",
        json={"ended_at": "2026-05-06T13:00:00Z"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "ended"
    assert body["ended_at"] == "2026-05-06T13:00:00Z"
    assert body["last_activity_at"] == "2026-05-06T13:00:00Z"


def test_end_rejects_before_start(client_factory):
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    resp = client.post(
        f"/v1/sessions/{payload['session_id']}/end",
        json={"ended_at": "2026-05-06T11:00:00Z"},
    )
    assert resp.status_code == 422


def test_end_idempotent_on_same_timestamp(client_factory):
    """A network retry posting the same ``ended_at`` is allowed."""
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    first = client.post(
        f"/v1/sessions/{payload['session_id']}/end",
        json={"ended_at": "2026-05-06T13:00:00Z"},
    )
    second = client.post(
        f"/v1/sessions/{payload['session_id']}/end",
        json={"ended_at": "2026-05-06T13:00:00Z"},
    )
    assert first.status_code == 200
    assert second.status_code == 200
    assert second.json()["ended_at"] == "2026-05-06T13:00:00Z"


def test_end_conflicts_on_different_timestamp(client_factory):
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    client.post(
        f"/v1/sessions/{payload['session_id']}/end",
        json={"ended_at": "2026-05-06T13:00:00Z"},
    )
    resp = client.post(
        f"/v1/sessions/{payload['session_id']}/end",
        json={"ended_at": "2026-05-06T14:00:00Z"},
    )
    assert resp.status_code == 409


def test_end_404_for_other_user(client_factory):
    a = client_factory("user-a")
    payload = _start_payload()
    a.post("/v1/sessions", json=payload)
    b = client_factory("user-b")
    resp = b.post(
        f"/v1/sessions/{payload['session_id']}/end",
        json={"ended_at": "2026-05-06T13:00:00Z"},
    )
    assert resp.status_code == 404


# ---------------------------------------------------------------------------
# POST /v1/sessions/{session_id}/turns
# ---------------------------------------------------------------------------


def test_create_turn_returns_record_with_computed_duration(client_factory):
    """``duration_ms`` is server-computed from the timestamps; clients
    don't get to set it."""
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)

    turn_id = _new_uuid()
    resp = client.post(
        f"/v1/sessions/{payload['session_id']}/turns",
        json={
            "turn_id": turn_id,
            "turn_index": 0,
            "started_at": "2026-05-06T12:00:01Z",
            "ended_at": "2026-05-06T12:00:06Z",
            "tool_call_count": 2,
            "model": "claude-sonnet-4-5",
        },
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["turn_id"] == turn_id
    assert body["session_id"] == payload["session_id"]
    assert body["turn_index"] == 0
    assert body["duration_ms"] == 5000
    assert body["tool_call_count"] == 2
    assert body["model"] == "claude-sonnet-4-5"
    assert body["started_at"].endswith("Z")
    assert body["ended_at"].endswith("Z")


def test_create_open_turn_has_null_duration(client_factory):
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    body = client.post(
        f"/v1/sessions/{payload['session_id']}/turns",
        json={
            "turn_id": _new_uuid(),
            "turn_index": 0,
            "started_at": "2026-05-06T12:00:01Z",
        },
    ).json()
    assert body["ended_at"] is None
    assert body["duration_ms"] is None
    assert body["tool_call_count"] == 0
    assert body["model"] is None


def test_create_turn_404_for_unknown_session(client_factory):
    client = client_factory()
    resp = client.post(
        f"/v1/sessions/{_new_uuid()}/turns",
        json={
            "turn_id": _new_uuid(),
            "turn_index": 0,
            "started_at": "2026-05-06T12:00:01Z",
        },
    )
    assert resp.status_code == 404


def test_create_turn_404_for_other_user(client_factory):
    a = client_factory("user-a")
    payload = _start_payload()
    a.post("/v1/sessions", json=payload)
    b = client_factory("user-b")
    resp = b.post(
        f"/v1/sessions/{payload['session_id']}/turns",
        json={
            "turn_id": _new_uuid(),
            "turn_index": 0,
            "started_at": "2026-05-06T12:00:01Z",
        },
    )
    assert resp.status_code == 404


def test_create_turn_persists_to_database(client_factory):
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    turn_id = _new_uuid()
    client.post(
        f"/v1/sessions/{payload['session_id']}/turns",
        json={
            "turn_id": turn_id,
            "turn_index": 0,
            "started_at": "2026-05-06T12:00:01Z",
            "ended_at": "2026-05-06T12:00:04Z",
        },
    )
    SessionLocal = client_factory.session_factory  # type: ignore[attr-defined]
    with SessionLocal() as s:
        row = s.get(Turn, turn_id)
        assert row is not None
        assert row.session_id == payload["session_id"]
        assert row.duration_ms == 3000


def test_duplicate_turn_id_conflicts(client_factory):
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    turn_id = _new_uuid()
    body = {
        "turn_id": turn_id,
        "turn_index": 0,
        "started_at": "2026-05-06T12:00:01Z",
        "ended_at": "2026-05-06T12:00:06Z",
    }
    assert (
        client.post(
            f"/v1/sessions/{payload['session_id']}/turns", json=body
        ).status_code
        == 201
    )
    resp = client.post(f"/v1/sessions/{payload['session_id']}/turns", json=body)
    assert resp.status_code == 409


def test_turn_with_ended_before_start_rejected(client_factory):
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    resp = client.post(
        f"/v1/sessions/{payload['session_id']}/turns",
        json={
            "turn_id": _new_uuid(),
            "turn_index": 0,
            "started_at": "2026-05-06T12:00:05Z",
            "ended_at": "2026-05-06T12:00:00Z",
        },
    )
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# GET /v1/sessions/{session_id}/turns
# ---------------------------------------------------------------------------


def test_list_turns_orders_by_index(client_factory):
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    # Insert out of order to prove the server sorts.
    for idx in (2, 0, 1):
        client.post(
            f"/v1/sessions/{payload['session_id']}/turns",
            json={
                "turn_id": _new_uuid(),
                "turn_index": idx,
                "started_at": "2026-05-06T12:00:01Z",
            },
        )
    body = client.get(f"/v1/sessions/{payload['session_id']}/turns").json()
    assert [r["turn_index"] for r in body] == [0, 1, 2]


def test_list_turns_404_for_other_user(client_factory):
    a = client_factory("user-a")
    payload = _start_payload()
    a.post("/v1/sessions", json=payload)
    b = client_factory("user-b")
    resp = b.get(f"/v1/sessions/{payload['session_id']}/turns")
    assert resp.status_code == 404


def test_list_turns_empty_for_new_session(client_factory):
    client = client_factory()
    payload = _start_payload()
    client.post("/v1/sessions", json=payload)
    body = client.get(f"/v1/sessions/{payload['session_id']}/turns").json()
    assert body == []
