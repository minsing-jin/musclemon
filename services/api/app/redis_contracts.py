"""Redis key and payload contracts for async Musclemon workers."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class MatchmakingQueueItem(_StrictModel):
    user_id: str = Field(min_length=1, max_length=128)
    enqueued_at: str
    preferred_friend_user_id: str | None = Field(default=None, max_length=128)


class NotificationQueueItem(_StrictModel):
    delivery_id: int = Field(ge=1)
    user_id: str = Field(min_length=1, max_length=128)
    battle_id: str = Field(min_length=1, max_length=64)
    channel: Literal["desktop", "mobile", "web", "cli_statusline"]
    enqueued_at: str


class PushDeviceCacheItem(_StrictModel):
    device_id: str = Field(min_length=1, max_length=64)
    provider: Literal["apns", "fcm", "web_push"]
    token: str = Field(min_length=8, max_length=512)
    enabled: bool


def session_cache_key(session_id: str) -> str:
    return f"session:{session_id}:cache"


def matchmaking_queue_key() -> str:
    return "matchmaking:queue"


def notifications_pending_key(user_id: str) -> str:
    return f"notifications:pending:{user_id}"


def push_devices_key(user_id: str) -> str:
    return f"push:devices:{user_id}"


__all__ = [
    "MatchmakingQueueItem",
    "NotificationQueueItem",
    "PushDeviceCacheItem",
    "matchmaking_queue_key",
    "notifications_pending_key",
    "push_devices_key",
    "session_cache_key",
]
