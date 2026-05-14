from __future__ import annotations

from typing import Iterator

from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import gameplay
from app.gameplay import gameplay_metadata
from app.pet import pet_metadata
from app.push_worker import dispatch_pending_mobile_notifications
from app.redis_contracts import (
    MatchmakingQueueItem,
    NotificationQueueItem,
    PushDeviceCacheItem,
    matchmaking_queue_key,
    notifications_pending_key,
    push_devices_key,
    session_cache_key,
)


def _db() -> Iterator[Session]:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    pet_metadata.create_all(engine)
    gameplay_metadata.create_all(engine)
    TestSession = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    db = TestSession()
    try:
        yield db
    finally:
        db.close()


def test_redis_key_contracts_and_payloads_are_stable():
    assert session_cache_key("s1") == "session:s1:cache"
    assert matchmaking_queue_key() == "matchmaking:queue"
    assert notifications_pending_key("u1") == "notifications:pending:u1"
    assert push_devices_key("u1") == "push:devices:u1"
    assert MatchmakingQueueItem(user_id="u1", enqueued_at="2026-05-11T00:00:00Z")
    assert NotificationQueueItem(
        delivery_id=1,
        user_id="u1",
        battle_id="battle-1",
        channel="mobile",
        enqueued_at="2026-05-11T00:00:00Z",
    )
    assert PushDeviceCacheItem(
        device_id="push-1",
        provider="apns",
        token="apns-token-123",
        enabled=True,
    )


def test_push_worker_dispatches_mobile_battle_payload_to_registered_devices():
    db = next(_db())
    battle = gameplay.Battle(
        battle_id="battle-1",
        user_id="alice",
        opponent_user_id="bob",
        winner_user_id="alice",
        seed="seed-1",
        user_score=42,
        opponent_score=31,
        created_at=gameplay._now(),
    )
    db.add(battle)
    db.add(
        gameplay.NotificationDelivery(
            user_id="alice",
            battle_id="battle-1",
            channel="mobile",
            created_at=gameplay._now(),
        )
    )
    db.add(
        gameplay.PushDevice(
            device_id="push-1",
            user_id="alice",
            platform="ios",
            provider="apns",
            token="apns-token-123",
            enabled=1,
            updated_at=gameplay._now(),
        )
    )
    db.commit()
    sends = []

    class Transport:
        def send(self, **kwargs):
            sends.append(kwargs)

    result = dispatch_pending_mobile_notifications(db=db, transport=Transport())
    assert result.attempted == 1
    assert result.sent == 1
    assert sends[0]["provider"] == "apns"
    assert sends[0]["token"] == "apns-token-123"
    assert sends[0]["data"] == {
        "type": "battle_result",
        "battle_id": "battle-1",
        "opponent_user_id": "bob",
        "result": "win",
    }
