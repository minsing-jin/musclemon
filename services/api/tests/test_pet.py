"""Tests for the pet + notification-event router. Self-contained: spins
up a FastAPI app bound to an in-memory SQLite engine so the suite does
not depend on whatever ``main.py`` the sibling agent ends up writing.

These cover the endpoints the desktop menu-bar app calls in Sub-AC 4:

* ``GET /v1/pets/me``                — fetch live pet status
* ``POST /v1/pets/me``               — bootstrap a pet
* ``POST /v1/pets/me/grant-xp``      — verify the pipeline that the
                                       desktop polls for after a workout
* ``POST /v1/notifications/events``  — desktop reports ack / dismissal
* ``GET /v1/notifications/events``   — server lists what was recorded

The wire-level field shapes are exercised here too (extra-key rejection,
ISO 8601 ``Z`` suffix on serialised timestamps, action-enum closure).
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import pet as pet_module
from app.pet import (
    BASE_HP,
    HP_PER_LEVEL,
    STAGE_CHAMPION_MIN_LEVEL,
    STAGE_TRAINEE_MIN_LEVEL,
    XP_PER_LEVEL,
    pet_metadata,
)


@pytest.fixture()
def client_factory():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    pet_metadata.create_all(engine)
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
    app.include_router(pet_module.router)
    app.dependency_overrides[pet_module.get_db] = override_get_db
    app.dependency_overrides[pet_module.get_current_user_id] = override_get_user

    client = TestClient(app)

    def factory(user_id: str = "user-1") -> TestClient:
        current_user["id"] = user_id
        return client

    factory.session_factory = TestSession  # type: ignore[attr-defined]
    return factory


# ---------------------------------------------------------------------------
# GET /v1/pets/me
# ---------------------------------------------------------------------------


def test_read_pet_returns_404_when_user_has_no_pet(client_factory):
    client = client_factory()
    resp = client.get("/v1/pets/me")
    assert resp.status_code == 404
    assert resp.json() == {"detail": "no pet"}


def test_create_then_read_returns_full_status(client_factory):
    client = client_factory()
    create_resp = client.post(
        "/v1/pets/me",
        json={"name": "Sparkjet", "species": "boltchik"},
    )
    assert create_resp.status_code == 201, create_resp.text
    body = create_resp.json()

    assert body["name"] == "Sparkjet"
    assert body["species"] == "boltchik"
    assert body["xp"] == 0
    # Brand new pet — level 1, hatchling stage, full level worth of XP to grow.
    assert body["level"] == 1
    assert body["evolution_stage"] == "hatchling"
    assert body["xp_in_current_level"] == 0
    assert body["xp_to_next_level"] == XP_PER_LEVEL
    # Timestamps must be canonical Z-suffixed ISO 8601 — same as elsewhere.
    assert body["created_at"].endswith("Z")
    assert body["updated_at"].endswith("Z")

    read_resp = client.get("/v1/pets/me")
    assert read_resp.status_code == 200
    assert read_resp.json() == body


def test_create_replaces_existing_pet(client_factory):
    client = client_factory()
    client.post("/v1/pets/me", json={"name": "Old", "species": "boltchik"})
    resp = client.post(
        "/v1/pets/me",
        json={"name": "New", "species": "tideling", "xp": 250},
    )
    assert resp.status_code == 201
    assert resp.json()["name"] == "New"
    assert resp.json()["species"] == "tideling"
    assert resp.json()["xp"] == 250


def test_pets_are_user_scoped(client_factory):
    a = client_factory("user-a")
    a.post("/v1/pets/me", json={"name": "Atlas", "species": "stoneling"})

    b = client_factory("user-b")
    assert b.get("/v1/pets/me").status_code == 404

    # And a separate pet for user-b does not bleed into user-a.
    b.post("/v1/pets/me", json={"name": "Bolt", "species": "boltchik"})
    a_again = client_factory("user-a")
    assert a_again.get("/v1/pets/me").json()["name"] == "Atlas"


def test_create_rejects_unknown_field(client_factory):
    client = client_factory()
    resp = client.post(
        "/v1/pets/me",
        json={"name": "Sparkjet", "species": "boltchik", "level": 99},
    )
    assert resp.status_code == 422


def test_create_rejects_empty_name(client_factory):
    client = client_factory()
    resp = client.post("/v1/pets/me", json={"name": "", "species": "boltchik"})
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# POST /v1/pets/me/grant-xp — XP / level / stage transitions
# ---------------------------------------------------------------------------


def test_grant_xp_updates_xp_total(client_factory):
    client = client_factory()
    client.post("/v1/pets/me", json={"name": "Sparkjet", "species": "boltchik"})
    resp = client.post("/v1/pets/me/grant-xp", json={"amount": 30})
    assert resp.status_code == 200
    body = resp.json()
    assert body["xp"] == 30
    assert body["xp_in_current_level"] == 30
    assert body["xp_to_next_level"] == XP_PER_LEVEL - 30


def test_grant_xp_advances_level_breakpoint(client_factory):
    client = client_factory()
    client.post("/v1/pets/me", json={"name": "Sparkjet", "species": "boltchik"})
    # 100 XP → start of level 2.
    resp = client.post("/v1/pets/me/grant-xp", json={"amount": XP_PER_LEVEL})
    assert resp.status_code == 200
    assert resp.json()["level"] == 2
    assert resp.json()["xp_in_current_level"] == 0
    assert resp.json()["xp_to_next_level"] == XP_PER_LEVEL


def test_grant_xp_drives_evolution_stages(client_factory):
    """Level breakpoints must match packages/shared/src/pet.ts.

    Trainee at level 10, champion at level 25 — the desktop popover renders
    the stage as a label, so a server-side mismatch would visibly drift.
    """
    client = client_factory()
    client.post("/v1/pets/me", json={"name": "Sparkjet", "species": "boltchik"})

    # Just below trainee — still hatchling.
    resp = client.post(
        "/v1/pets/me/grant-xp",
        json={"amount": (STAGE_TRAINEE_MIN_LEVEL - 1) * XP_PER_LEVEL - 1},
    )
    assert resp.json()["evolution_stage"] == "hatchling"

    # +1 to land exactly on level 10 boundary.
    client.post("/v1/pets/me/grant-xp", json={"amount": XP_PER_LEVEL})
    resp = client.get("/v1/pets/me")
    assert resp.json()["level"] == STAGE_TRAINEE_MIN_LEVEL
    assert resp.json()["evolution_stage"] == "trainee"

    # Ramp up to champion.
    delta = (STAGE_CHAMPION_MIN_LEVEL - STAGE_TRAINEE_MIN_LEVEL) * XP_PER_LEVEL
    client.post("/v1/pets/me/grant-xp", json={"amount": delta})
    resp = client.get("/v1/pets/me")
    assert resp.json()["level"] == STAGE_CHAMPION_MIN_LEVEL
    assert resp.json()["evolution_stage"] == "champion"


def test_grant_xp_requires_existing_pet(client_factory):
    client = client_factory()
    resp = client.post("/v1/pets/me/grant-xp", json={"amount": 10})
    assert resp.status_code == 404


def test_grant_xp_rejects_non_positive_amount(client_factory):
    client = client_factory()
    client.post("/v1/pets/me", json={"name": "Sparkjet", "species": "boltchik"})
    resp = client.post("/v1/pets/me/grant-xp", json={"amount": 0})
    assert resp.status_code == 422
    resp = client.post("/v1/pets/me/grant-xp", json={"amount": -5})
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# POST /v1/notifications/events
# ---------------------------------------------------------------------------


T0 = "2026-05-06T12:00:00Z"


def _event_payload(action: str, **overrides) -> dict:
    return {
        "notification_id": "notif-abc",
        "action": action,
        "occurred_at": T0,
        "trigger": "no_action_idle",
        **overrides,
    }


def test_record_acknowledged_event(client_factory):
    client = client_factory()
    resp = client.post("/v1/notifications/events", json=_event_payload("acknowledged"))
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["notification_id"] == "notif-abc"
    assert body["action"] == "acknowledged"
    assert body["trigger"] == "no_action_idle"
    assert body["occurred_at"] == "2026-05-06T12:00:00Z"
    # Server stamps received_at independently of the client clock.
    assert body["received_at"].endswith("Z")
    received = datetime.fromisoformat(body["received_at"].replace("Z", "+00:00"))
    assert received.tzinfo is not None
    assert (datetime.now(timezone.utc) - received).total_seconds() < 5


def test_record_dismissed_event(client_factory):
    client = client_factory()
    resp = client.post("/v1/notifications/events", json=_event_payload("dismissed"))
    assert resp.status_code == 201
    assert resp.json()["action"] == "dismissed"


def test_record_event_rejects_invalid_action(client_factory):
    client = client_factory()
    resp = client.post(
        "/v1/notifications/events",
        json=_event_payload("clicked"),  # not in the closed enum
    )
    assert resp.status_code == 422


def test_record_event_rejects_naive_timestamp(client_factory):
    client = client_factory()
    resp = client.post(
        "/v1/notifications/events",
        json=_event_payload("acknowledged", occurred_at="2026-05-06T12:00:00"),
    )
    assert resp.status_code == 422


def test_record_event_accepts_offset_form(client_factory):
    """Both the canonical ``Z`` form and ``+00:00`` are valid wire input,
    same as the session schemas."""
    client = client_factory()
    resp = client.post(
        "/v1/notifications/events",
        json=_event_payload("acknowledged", occurred_at="2026-05-06T12:00:00+00:00"),
    )
    assert resp.status_code == 201
    # Normalised back to ``Z`` on the way out.
    assert resp.json()["occurred_at"].endswith("Z")


def test_list_events_orders_newest_first_and_scopes_by_user(client_factory):
    a = client_factory("user-a")
    a.post(
        "/v1/notifications/events",
        json={
            "notification_id": "n-1",
            "action": "acknowledged",
            "occurred_at": "2026-05-06T12:00:00Z",
        },
    )
    a.post(
        "/v1/notifications/events",
        json={
            "notification_id": "n-2",
            "action": "dismissed",
            "occurred_at": "2026-05-06T12:01:00Z",
        },
    )

    listing = a.get("/v1/notifications/events").json()
    assert [e["notification_id"] for e in listing["events"]] == ["n-2", "n-1"]

    b = client_factory("user-b")
    assert b.get("/v1/notifications/events").json() == {"events": []}


def test_list_events_caps_at_limit(client_factory):
    client = client_factory()
    for i in range(5):
        client.post(
            "/v1/notifications/events",
            json={
                "notification_id": f"n-{i}",
                "action": "acknowledged",
                "occurred_at": "2026-05-06T12:00:00Z",
            },
        )
    listing = client.get("/v1/notifications/events", params={"limit": 2}).json()
    assert len(listing["events"]) == 2
    # Newest-first means n-4 then n-3.
    assert [e["notification_id"] for e in listing["events"]] == ["n-4", "n-3"]


def test_list_events_rejects_out_of_range_limit(client_factory):
    client = client_factory()
    assert client.get("/v1/notifications/events", params={"limit": 0}).status_code == 422
    assert (
        client.get("/v1/notifications/events", params={"limit": 1_000}).status_code
        == 422
    )


# ---------------------------------------------------------------------------
# hp field on PetStatus (Sub-AC 2b-i — HP derived from level)
# ---------------------------------------------------------------------------


def test_full_status_includes_hp(client_factory):
    """GET /v1/pets/me must include an ``hp`` field >= 1."""
    client = client_factory()
    client.post("/v1/pets/me", json={"name": "Sparkjet", "species": "boltchik"})
    body = client.get("/v1/pets/me").json()
    assert "hp" in body
    assert body["hp"] == BASE_HP  # level 1 → BASE_HP + 0 * HP_PER_LEVEL


def test_hp_grows_with_level(client_factory):
    """HP increases deterministically with level (BASE_HP + (level-1) * HP_PER_LEVEL)."""
    client = client_factory()
    client.post("/v1/pets/me", json={"name": "Sparkjet", "species": "boltchik"})
    # Grant enough XP for level 5 (4 * XP_PER_LEVEL XP → level 5).
    client.post("/v1/pets/me/grant-xp", json={"amount": 4 * XP_PER_LEVEL})
    body = client.get("/v1/pets/me").json()
    assert body["level"] == 5
    assert body["hp"] == BASE_HP + 4 * HP_PER_LEVEL


# ---------------------------------------------------------------------------
# GET /api/pet/status  (Sub-AC 2b-i canonical endpoint)
# ---------------------------------------------------------------------------


def test_pet_status_returns_404_when_no_pet(client_factory):
    client = client_factory()
    resp = client.get("/api/pet/status")
    assert resp.status_code == 404
    assert resp.json() == {"detail": "no pet"}


def test_pet_status_returns_hp_xp_evolution(client_factory):
    """GET /api/pet/status must return hp, xp, and evolution_stage for an existing pet."""
    client = client_factory()
    client.post("/v1/pets/me", json={"name": "Sparkjet", "species": "boltchik"})
    resp = client.get("/api/pet/status")
    assert resp.status_code == 200
    body = resp.json()
    assert set(body.keys()) == {"hp", "xp", "evolution_stage"}
    assert body["xp"] == 0
    assert body["hp"] == BASE_HP
    assert body["evolution_stage"] == "hatchling"


def test_pet_status_reflects_xp_changes(client_factory):
    """After granting XP, GET /api/pet/status returns the updated values."""
    client = client_factory()
    client.post("/v1/pets/me", json={"name": "Sparkjet", "species": "boltchik"})
    client.post("/v1/pets/me/grant-xp", json={"amount": 250})
    resp = client.get("/api/pet/status")
    assert resp.status_code == 200
    body = resp.json()
    assert body["xp"] == 250
    # level = 250 // 100 + 1 = 3
    assert body["hp"] == BASE_HP + 2 * HP_PER_LEVEL
    assert body["evolution_stage"] == "hatchling"


def test_pet_status_shows_evolved_stage(client_factory):
    """evolution_stage in GET /api/pet/status mirrors the full-status endpoint."""
    client = client_factory()
    client.post("/v1/pets/me", json={"name": "Sparkjet", "species": "boltchik"})
    # Reach trainee (level 10 → 9 * XP_PER_LEVEL XP needed after level 1).
    client.post(
        "/v1/pets/me/grant-xp",
        json={"amount": (STAGE_TRAINEE_MIN_LEVEL - 1) * XP_PER_LEVEL},
    )
    resp = client.get("/api/pet/status")
    assert resp.json()["evolution_stage"] == "trainee"


def test_pet_status_is_user_scoped(client_factory):
    """GET /api/pet/status must respect user isolation."""
    a = client_factory("user-a")
    a.post("/v1/pets/me", json={"name": "Atlas", "species": "stoneling"})
    a.post("/v1/pets/me/grant-xp", json={"amount": 50})

    b = client_factory("user-b")
    # User B has no pet yet.
    assert b.get("/api/pet/status").status_code == 404
    # Create a separate pet for B; must not see A's XP.
    b.post("/v1/pets/me", json={"name": "Bolt", "species": "boltchik"})
    assert b.get("/api/pet/status").json()["xp"] == 0

    # User A's status is unchanged.
    a_again = client_factory("user-a")
    assert a_again.get("/api/pet/status").json()["xp"] == 50
