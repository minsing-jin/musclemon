from __future__ import annotations

from typing import Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import gameplay
from app.gameplay import XP_PER_REP, gameplay_metadata
from app.pet import pet_metadata, router as pet_router


@pytest.fixture()
def client_factory():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    pet_metadata.create_all(engine)
    gameplay_metadata.create_all(engine)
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
    app.include_router(pet_router)
    app.include_router(gameplay.router)
    app.dependency_overrides[gameplay.get_db] = override_get_db
    app.dependency_overrides[gameplay.get_current_user_id] = override_get_user

    # The pet router has its own dependency functions; override them too.
    from app import pet as pet_module

    app.dependency_overrides[pet_module.get_db] = override_get_db
    app.dependency_overrides[pet_module.get_current_user_id] = override_get_user

    client = TestClient(app)

    def factory(user_id: str = "user-1") -> TestClient:
        current_user["id"] = user_id
        return client

    return factory


def test_auth_callback_supports_all_required_providers(client_factory):
    client = client_factory()
    providers = ["github", "google", "apple", "magic_link"]
    user_ids = set()
    for provider in providers:
        resp = client.post(
            f"/v1/auth/{provider}/callback",
            json={"provider_subject": f"{provider}-123", "email": f"{provider}@example.com"},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["provider"] == provider
        assert body["access_token"].startswith("demo.user_")
        user_ids.add(body["user_id"])
    assert len(user_ids) == len(providers)


def test_verified_workout_updates_xp_and_mapped_stat_without_media_upload(client_factory):
    client = client_factory("athlete")
    client.post("/v1/pets/me", json={"name": "Bolt", "species": "spark"})
    resp = client.post(
        "/v1/workouts/verified",
        json={"exercise": "pushup", "reps": 10, "verification": "camera_pose"},
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["xp_awarded"] == 10 * XP_PER_REP["pushup"]
    assert body["total_xp"] == body["xp_awarded"]
    assert body["stat_updated"] == "atk"
    assert body["stats"]["atk"] == 10

    pet = client.get("/v1/pets/me").json()
    assert pet["xp"] == body["xp_awarded"]

    blocked = client.post(
        "/v1/workouts/verified",
        json={
            "exercise": "pushup",
            "reps": 1,
            "verification": "camera_pose",
            "video_url": "https://example.invalid/raw.mov",
        },
    )
    assert blocked.status_code == 422


def test_verified_workout_client_id_is_idempotent_for_wearable_sync(client_factory):
    client = client_factory("athlete")
    client.post("/v1/pets/me", json={"name": "Bolt", "species": "spark"})
    payload = {
        "exercise": "squat",
        "reps": 12,
        "verification": "wearable",
        "client_workout_id": "healthkit_hk-workout-abc",
    }
    first = client.post("/v1/workouts/verified", json=payload)
    second = client.post("/v1/workouts/verified", json=payload)
    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert first.json()["workout_id"] == second.json()["workout_id"]
    assert first.json()["total_xp"] == second.json()["total_xp"]

    pet = client.get("/v1/pets/me").json()
    assert pet["xp"] == first.json()["xp_awarded"]


def test_healthkit_sync_batches_wearable_workouts_without_double_counting(client_factory):
    client = client_factory("athlete")
    client.post("/v1/pets/me", json={"name": "Bolt", "species": "spark"})
    payload = {
        "workouts": [
            {
                "uuid": "hk-1",
                "exercise": "squat",
                "reps": 10,
                "duration_seconds": 60,
            },
            {
                "uuid": "hk-2",
                "exercise": "burpee",
                "reps": 5,
                "duration_seconds": 30,
            },
        ]
    }
    first = client.post("/v1/healthkit/workouts/sync", json=payload)
    second = client.post("/v1/healthkit/workouts/sync", json=payload)
    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert len(first.json()["synced"]) == 2
    assert first.json()["total_xp"] == second.json()["total_xp"]
    assert first.json()["synced"][0]["workout_id"] == "healthkit_hk-1"
    assert first.json()["synced"][1]["verification"] == "wearable"


def test_push_device_registration_validates_provider_for_platform(client_factory):
    client = client_factory("athlete")
    resp = client.post(
        "/v1/push/devices",
        json={"platform": "ios", "provider": "apns", "token": "apns-token-123"},
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["platform"] == "ios"
    assert body["provider"] == "apns"
    assert body["enabled"] is True

    bad = client.post(
        "/v1/push/devices",
        json={"platform": "ios", "provider": "fcm", "token": "fcm-token-123"},
    )
    assert bad.status_code == 422


def test_friend_invite_acceptance_is_user_scoped(client_factory):
    alice = client_factory("alice")
    invite = alice.post("/v1/friends/invites", json={"recipient_user_id": "bob"}).json()

    charlie = client_factory("charlie")
    assert charlie.post(f"/v1/friends/invites/{invite['invite_id']}/accept").status_code == 404

    bob = client_factory("bob")
    accepted = bob.post(f"/v1/friends/invites/{invite['invite_id']}/accept")
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["friend_user_id"] == "alice"

    assert bob.get("/v1/friends").json()["friends"][0]["friend_user_id"] == "alice"
    assert client_factory("alice").get("/v1/friends").json()["friends"][0]["friend_user_id"] == "bob"


def test_auto_match_runs_deterministic_battle_and_records_all_delivery_surfaces(client_factory):
    alice = client_factory("alice")
    alice.post("/v1/pets/me", json={"name": "A", "species": "spark", "xp": 200})
    invite = alice.post("/v1/friends/invites", json={"recipient_user_id": "bob"}).json()

    bob = client_factory("bob")
    bob.post("/v1/pets/me", json={"name": "B", "species": "stone", "xp": 100})
    bob.post(f"/v1/friends/invites/{invite['invite_id']}/accept")

    battle = client_factory("alice").post("/v1/matches/auto")
    assert battle.status_code == 201, battle.text
    body = battle.json()
    assert body["opponent_user_id"] == "bob"
    assert body["winner_user_id"] in {"alice", "bob"}
    assert set(body["notification_channels"]) == {"desktop", "mobile", "web", "cli_statusline"}

    latest = client_factory("alice").get("/v1/battles/latest")
    assert latest.status_code == 200
    assert latest.json()["battle_id"] == body["battle_id"]

    bob_latest = client_factory("bob").get("/v1/battles/latest")
    assert bob_latest.status_code == 200
    assert bob_latest.json()["battle_id"] == body["battle_id"]
    assert set(bob_latest.json()["notification_channels"]) == {
        "desktop",
        "mobile",
        "web",
        "cli_statusline",
    }


def test_cli_statusline_snapshot_includes_evolved_pet_and_latest_battle(client_factory):
    alice = client_factory("alice")
    alice.post("/v1/pets/me", json={"name": "A", "species": "spark", "xp": 900})
    invite = alice.post("/v1/friends/invites", json={"recipient_user_id": "bob"}).json()

    bob = client_factory("bob")
    bob.post("/v1/pets/me", json={"name": "B", "species": "stone", "xp": 100})
    bob.post(f"/v1/friends/invites/{invite['invite_id']}/accept")

    battle = client_factory("alice").post("/v1/matches/auto").json()
    statusline = client_factory("alice").get("/v1/cli/statusline")
    assert statusline.status_code == 200, statusline.text
    body = statusline.json()
    assert body["pet_name"] == "A"
    assert body["level"] == 10
    assert body["evolution_stage"] == "trainee"
    assert body["latest_battle"]["battle_id"] == battle["battle_id"]
    assert body["latest_battle"]["opponent_user_id"] == "bob"
    assert body["latest_battle"]["result"] in {"win", "loss"}
    assert "A Lv.10 trainee 900 XP | battle" in body["text"]


def test_storage_manifest_documents_postgres_redis_and_camera_privacy(client_factory):
    body = client_factory().get("/v1/storage/manifest").json()
    assert "pets" in body["postgres_tables"]
    assert "matches" in body["postgres_tables"]
    assert "push_devices" in body["postgres_tables"]
    assert "matchmaking:queue" in body["redis_keys"]
    assert "push:devices:{user_id}" in body["redis_keys"]
    assert any("camera video" in invariant for invariant in body["privacy_invariants"])
