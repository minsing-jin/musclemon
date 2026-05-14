"""Tests for the snooze router. Self-contained: spins up its own FastAPI
app and SQLite engine so it does not depend on whatever ``main.py`` the
sibling-task agent ends up writing."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import snooze
from app.snooze import (
    DEFAULT_SNOOZE_SECONDS,
    PromptSuppression,
    is_prompt_suppressed,
    snooze_metadata,
)


@pytest.fixture()
def client_factory():
    """Build a TestClient bound to a fresh SQLite engine, with hooks to
    swap the authenticated user id between requests."""

    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    snooze_metadata.create_all(engine)
    TestSession = sessionmaker(bind=engine, autoflush=False, autocommit=False)

    current_user = {"id": "user-1"}

    def override_get_db():
        db = TestSession()
        try:
            yield db
        finally:
            db.close()

    def override_get_user():
        return current_user["id"]

    app = FastAPI()
    app.include_router(snooze.router)
    app.dependency_overrides[snooze.get_db] = override_get_db
    app.dependency_overrides[snooze.get_current_user_id] = override_get_user

    client = TestClient(app)

    def factory(user_id: str = "user-1") -> TestClient:
        current_user["id"] = user_id
        return client

    factory.session_factory = TestSession  # type: ignore[attr-defined]
    return factory


def test_snooze_sets_a_5_minute_default_window(client_factory):
    client = client_factory()
    before = datetime.now(timezone.utc)
    resp = client.post("/v1/prompts/snooze", json={})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    snoozed_until = datetime.fromisoformat(body["snoozed_until"])
    delta = snoozed_until - before
    # Must be roughly 5 minutes — allow a generous 5-second slack.
    assert timedelta(seconds=DEFAULT_SNOOZE_SECONDS - 5) <= delta <= timedelta(
        seconds=DEFAULT_SNOOZE_SECONDS + 5
    )
    assert body["seconds_remaining"] is not None
    assert 290 <= body["seconds_remaining"] <= 300
    assert DEFAULT_SNOOZE_SECONDS == 300


def test_snooze_supports_custom_duration(client_factory):
    client = client_factory()
    resp = client.post("/v1/prompts/snooze", json={"duration_seconds": 60})
    assert resp.status_code == 200
    assert 55 <= resp.json()["seconds_remaining"] <= 60


def test_snooze_rejects_zero_duration(client_factory):
    client = client_factory()
    resp = client.post("/v1/prompts/snooze", json={"duration_seconds": 0})
    assert resp.status_code == 422


def test_disable_for_session_persists_session_id(client_factory):
    client = client_factory()
    resp = client.post("/v1/prompts/disable-session", json={"session_id": "sess-abc"})
    assert resp.status_code == 200
    assert resp.json()["disabled_for_session_id"] == "sess-abc"


def test_decision_blocks_during_snooze(client_factory):
    client = client_factory()
    client.post("/v1/prompts/snooze", json={})
    resp = client.get("/v1/prompts/suppression/decision")
    assert resp.status_code == 200
    body = resp.json()
    assert body["allowed"] is False
    assert body["reason"] == "snoozed"
    assert "snoozed_until" in body


def test_decision_blocks_for_matching_session_id(client_factory):
    client = client_factory()
    client.post("/v1/prompts/disable-session", json={"session_id": "sess-1"})

    blocked = client.get(
        "/v1/prompts/suppression/decision",
        params={"active_session_id": "sess-1"},
    ).json()
    assert blocked == {"allowed": False, "reason": "session_disabled", "session_id": "sess-1"}

    # A different active session is not affected.
    allowed = client.get(
        "/v1/prompts/suppression/decision",
        params={"active_session_id": "sess-2"},
    ).json()
    assert allowed == {"allowed": True}

    # Without an active_session_id we cannot match — also allowed.
    no_session = client.get("/v1/prompts/suppression/decision").json()
    assert no_session == {"allowed": True}


def test_clear_resets_state(client_factory):
    client = client_factory()
    client.post("/v1/prompts/snooze", json={})
    client.post("/v1/prompts/disable-session", json={"session_id": "sess-1"})
    cleared = client.delete("/v1/prompts/suppression").json()
    assert cleared["snoozed_until"] is None
    assert cleared["disabled_for_session_id"] is None
    decision = client.get(
        "/v1/prompts/suppression/decision",
        params={"active_session_id": "sess-1"},
    ).json()
    assert decision == {"allowed": True}


def test_decision_allows_again_after_snooze_expires(client_factory):
    """Manipulate the row directly to a past deadline — simpler than
    sleeping 5 minutes in tests."""
    client = client_factory()
    # Establish the row.
    client.post("/v1/prompts/snooze", json={"duration_seconds": 60})

    SessionLocal = client_factory.session_factory  # type: ignore[attr-defined]
    with SessionLocal() as s:  # type: Session
        row = s.get(PromptSuppression, "user-1")
        assert row is not None
        row.snoozed_until = datetime.now(timezone.utc) - timedelta(seconds=1)
        s.commit()

    decision = client.get("/v1/prompts/suppression/decision").json()
    assert decision == {"allowed": True}

    # The read endpoint also masks the expired deadline as ``None``.
    state = client.get("/v1/prompts/suppression").json()
    assert state["snoozed_until"] is None


def test_users_are_isolated(client_factory):
    a = client_factory("user-a")
    a.post("/v1/prompts/snooze", json={"duration_seconds": 600})

    b = client_factory("user-b")
    state_b = b.get("/v1/prompts/suppression").json()
    assert state_b["snoozed_until"] is None
    decision_b = b.get("/v1/prompts/suppression/decision").json()
    assert decision_b == {"allowed": True}


def test_is_prompt_suppressed_helper(client_factory):
    client = client_factory()
    client.post("/v1/prompts/snooze", json={"duration_seconds": 60})

    SessionLocal = client_factory.session_factory  # type: ignore[attr-defined]
    with SessionLocal() as s:
        assert is_prompt_suppressed(s, "user-1") is True
        assert is_prompt_suppressed(s, "someone-else") is False
