"""Push notification fan-out worker contract.

The worker is intentionally transport-injectable. Production can bind APNs,
FCM, and Web Push senders; tests can pass a fake sender and verify payloads
without network credentials.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping, Protocol

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.gameplay import Battle, NotificationDelivery, PushDevice


class PushTransport(Protocol):
    def send(
        self,
        *,
        provider: str,
        token: str,
        title: str,
        body: str,
        data: Mapping[str, str],
    ) -> None:
        ...


@dataclass(frozen=True)
class PushSendResult:
    attempted: int
    sent: int
    skipped: int


def build_battle_push_payload(
    *,
    battle: Battle,
    recipient_user_id: str,
) -> dict[str, Any]:
    is_user_side = battle.user_id == recipient_user_id
    opponent_id = battle.opponent_user_id if is_user_side else battle.user_id
    user_score = battle.user_score if is_user_side else battle.opponent_score
    opponent_score = battle.opponent_score if is_user_side else battle.user_score
    result = "win" if battle.winner_user_id == recipient_user_id else "loss"
    return {
        "title": "Musclemon battle finished",
        "body": f"{result.upper()} vs {opponent_id} {user_score}-{opponent_score}",
        "data": {
            "type": "battle_result",
            "battle_id": battle.battle_id,
            "opponent_user_id": opponent_id,
            "result": result,
        },
    }


def dispatch_pending_mobile_notifications(
    *,
    db: Session,
    transport: PushTransport,
    limit: int = 100,
) -> PushSendResult:
    deliveries = (
        db.execute(
            select(NotificationDelivery)
            .where(NotificationDelivery.channel == "mobile")
            .order_by(NotificationDelivery.delivery_id.asc())
            .limit(limit)
        )
        .scalars()
        .all()
    )
    attempted = sent = skipped = 0
    for delivery in deliveries:
        battle = db.get(Battle, delivery.battle_id)
        if battle is None:
            skipped += 1
            continue
        devices = (
            db.execute(
                select(PushDevice).where(
                    PushDevice.user_id == delivery.user_id,
                    PushDevice.enabled == 1,
                )
            )
            .scalars()
            .all()
        )
        if not devices:
            skipped += 1
            continue
        payload = build_battle_push_payload(battle=battle, recipient_user_id=delivery.user_id)
        for device in devices:
            attempted += 1
            transport.send(
                provider=device.provider,
                token=device.token,
                title=payload["title"],
                body=payload["body"],
                data=payload["data"],
            )
            sent += 1
    return PushSendResult(attempted=attempted, sent=sent, skipped=skipped)


__all__ = [
    "PushSendResult",
    "build_battle_push_payload",
    "dispatch_pending_mobile_notifications",
]
