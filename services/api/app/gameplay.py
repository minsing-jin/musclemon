"""Production-lite gameplay backend endpoints.

This module fills the large backend gap left after the initial scaffold:
auth entrypoints, verified workouts, friend invites, deterministic
matching/battles, notification fan-out records, and a schema manifest for
the intended Postgres/Redis deployment.

The implementation follows the existing router pattern in ``pet.py`` and
``sessions.py``: local metadata, import-side-effect-free dependency hooks,
and user ownership enforced through ``get_current_user_id``.
"""

from __future__ import annotations

import hashlib
from datetime import datetime, timezone
from typing import Annotated, Any, Iterator, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field, field_serializer
from sqlalchemy import BigInteger, DateTime, Integer, String, UniqueConstraint, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

from app.pet import Pet, _stage_from_level, XP_PER_LEVEL


AuthProvider = Literal["github", "google", "apple", "magic_link"]
ExerciseType = Literal["pushup", "plank", "squat", "burpee"]
VerificationMethod = Literal["timer", "camera_pose", "wearable"]
InviteStatus = Literal["pending", "accepted"]
NotificationChannel = Literal["desktop", "mobile", "web", "cli_statusline"]
PushPlatform = Literal["ios", "android", "web"]
PushProvider = Literal["apns", "fcm", "web_push"]

XP_PER_REP: dict[ExerciseType, int] = {
    "pushup": 10,
    "plank": 8,
    "squat": 8,
    "burpee": 12,
}

STAT_FOR_EXERCISE: dict[ExerciseType, str] = {
    "pushup": "atk",
    "plank": "defense",
    "squat": "hp",
    "burpee": "spd",
}


class GameplayBase(DeclarativeBase):
    """Local declarative base. Parent apps should call
    ``gameplay_metadata.create_all(bind=engine)`` together with sibling
    router metadata.
    """


gameplay_metadata = GameplayBase.metadata


class AuthIdentity(GameplayBase):
    __tablename__ = "auth_identities"
    __table_args__ = (UniqueConstraint("provider", "provider_subject"),)

    user_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    provider: Mapped[str] = mapped_column(String(32), nullable=False)
    provider_subject: Mapped[str] = mapped_column(String(256), nullable=False)
    email: Mapped[Optional[str]] = mapped_column(String(320), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    last_login_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class PetStats(GameplayBase):
    __tablename__ = "pet_stats"

    user_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    atk: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    defense: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    hp: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    spd: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class Workout(GameplayBase):
    __tablename__ = "verified_workouts"

    workout_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    exercise: Mapped[str] = mapped_column(String(16), nullable=False)
    reps: Mapped[int] = mapped_column(Integer, nullable=False)
    verification: Mapped[str] = mapped_column(String(16), nullable=False)
    xp_awarded: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class FriendInvite(GameplayBase):
    __tablename__ = "friend_invites"

    invite_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    sender_user_id: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    recipient_user_id: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    accepted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class Friendship(GameplayBase):
    __tablename__ = "friendships"
    __table_args__ = (UniqueConstraint("user_a_id", "user_b_id"),)

    friendship_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_a_id: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    user_b_id: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class Battle(GameplayBase):
    __tablename__ = "battles"

    battle_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    opponent_user_id: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    winner_user_id: Mapped[str] = mapped_column(String(128), nullable=False)
    seed: Mapped[str] = mapped_column(String(64), nullable=False)
    user_score: Mapped[int] = mapped_column(Integer, nullable=False)
    opponent_score: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class Match(GameplayBase):
    __tablename__ = "matches"

    match_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    opponent_user_id: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    battle_id: Mapped[Optional[str]] = mapped_column(String(64), index=True, nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    matched_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class NotificationDelivery(GameplayBase):
    __tablename__ = "notification_deliveries"

    delivery_id: Mapped[int] = mapped_column(
        BigInteger().with_variant(Integer, "sqlite"),
        primary_key=True,
        autoincrement=True,
    )
    user_id: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    battle_id: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    channel: Mapped[str] = mapped_column(String(32), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class PushDevice(GameplayBase):
    __tablename__ = "push_devices"
    __table_args__ = (UniqueConstraint("provider", "token"),)

    device_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    platform: Mapped[str] = mapped_column(String(16), nullable=False)
    provider: Mapped[str] = mapped_column(String(16), nullable=False)
    token: Mapped[str] = mapped_column(String(512), nullable=False)
    enabled: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


def get_db() -> Iterator[Session]:  # pragma: no cover - placeholder
    raise NotImplementedError("gameplay.get_db must be overridden")


def get_current_user_id() -> str:  # pragma: no cover - placeholder
    raise NotImplementedError("gameplay.get_current_user_id must be overridden")


DbDep = Annotated[Session, Depends(get_db)]
UserIdDep = Annotated[str, Depends(get_current_user_id)]


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _format_iso_utc(dt: datetime) -> str:
    iso = _as_utc(dt).astimezone(timezone.utc).isoformat()
    return iso[: -len("+00:00")] + "Z" if iso.endswith("+00:00") else iso


def _stable_id(prefix: str, *parts: object) -> str:
    digest = hashlib.sha256("|".join(map(str, parts)).encode("utf-8")).hexdigest()[:20]
    return f"{prefix}_{digest}"


def _ordered_pair(a: str, b: str) -> tuple[str, str]:
    return (a, b) if a < b else (b, a)


def _level_from_xp(xp: int) -> int:
    return 1 if xp <= 0 else xp // XP_PER_LEVEL + 1


def _get_pet(db: Session, user_id: str) -> Pet:
    pet = db.execute(select(Pet).where(Pet.user_id == user_id)).scalar_one_or_none()
    if pet is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="no pet")
    return pet


def _get_or_create_stats(db: Session, user_id: str) -> PetStats:
    stats = db.get(PetStats, user_id)
    if stats is None:
        stats = PetStats(user_id=user_id, atk=0, defense=0, hp=0, spd=0, updated_at=_now())
        db.add(stats)
    return stats


def _score(pet: Pet, stats: PetStats, seed: str) -> int:
    level = _level_from_xp(pet.xp)
    jitter = int(hashlib.sha256(f"{seed}:{pet.user_id}".encode()).hexdigest()[:4], 16) % 7
    return (
        level * 10
        + stats.atk * 3
        + stats.defense * 2
        + stats.hp
        + stats.spd * 2
        + jitter
    )


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class AuthRequest(_StrictModel):
    provider_subject: str = Field(min_length=1, max_length=256)
    email: Optional[str] = Field(default=None, max_length=320)


class AuthSession(_StrictModel):
    user_id: str
    provider: AuthProvider
    email: Optional[str]
    access_token: str
    created_at: datetime
    last_login_at: datetime

    @field_serializer("created_at", "last_login_at")
    def _ser_ts(self, v: datetime) -> str:
        return _format_iso_utc(v)


class VerifiedWorkoutRequest(_StrictModel):
    exercise: ExerciseType
    reps: int = Field(ge=1, le=500)
    verification: VerificationMethod
    duration_seconds: Optional[int] = Field(default=None, ge=1, le=24 * 60 * 60)
    client_workout_id: Optional[str] = Field(default=None, min_length=1, max_length=64)


class PetStatsRecord(_StrictModel):
    atk: int
    defense: int
    hp: int
    spd: int


class VerifiedWorkoutResponse(_StrictModel):
    workout_id: str
    exercise: ExerciseType
    reps: int
    verification: VerificationMethod
    xp_awarded: int
    total_xp: int
    evolution_stage: str
    stat_updated: str
    stats: PetStatsRecord
    created_at: datetime

    @field_serializer("created_at")
    def _ser_ts(self, v: datetime) -> str:
        return _format_iso_utc(v)


class HealthKitWorkout(_StrictModel):
    uuid: str = Field(min_length=1, max_length=96)
    exercise: ExerciseType
    reps: int = Field(ge=1, le=500)
    duration_seconds: Optional[int] = Field(default=None, ge=1, le=24 * 60 * 60)
    ended_at: Optional[datetime] = None


class HealthKitSyncRequest(_StrictModel):
    workouts: list[HealthKitWorkout] = Field(min_length=1, max_length=100)


class HealthKitSyncResponse(_StrictModel):
    synced: list[VerifiedWorkoutResponse]
    total_xp: int


class CreateInviteRequest(_StrictModel):
    recipient_user_id: str = Field(min_length=1, max_length=128)


class FriendInviteRecord(_StrictModel):
    invite_id: str
    sender_user_id: str
    recipient_user_id: str
    status: InviteStatus
    created_at: datetime
    accepted_at: Optional[datetime]

    @field_serializer("created_at", "accepted_at")
    def _ser_ts(self, v: Optional[datetime]) -> Optional[str]:
        return None if v is None else _format_iso_utc(v)


class FriendshipRecord(_StrictModel):
    friendship_id: str
    friend_user_id: str
    created_at: datetime

    @field_serializer("created_at")
    def _ser_ts(self, v: datetime) -> str:
        return _format_iso_utc(v)


class FriendshipList(_StrictModel):
    friends: list[FriendshipRecord]


class BattleRecord(_StrictModel):
    battle_id: str
    user_id: str
    opponent_user_id: str
    winner_user_id: str
    seed: str
    user_score: int
    opponent_score: int
    notification_channels: list[NotificationChannel]
    created_at: datetime

    @field_serializer("created_at")
    def _ser_ts(self, v: datetime) -> str:
        return _format_iso_utc(v)


class PushDeviceRequest(_StrictModel):
    platform: PushPlatform
    provider: PushProvider
    token: str = Field(min_length=8, max_length=512)


class PushDeviceRecord(_StrictModel):
    device_id: str
    platform: PushPlatform
    provider: PushProvider
    enabled: bool
    updated_at: datetime

    @field_serializer("updated_at")
    def _ser_ts(self, v: datetime) -> str:
        return _format_iso_utc(v)


class CliStatuslineBattle(_StrictModel):
    battle_id: str
    opponent_user_id: str
    winner_user_id: str
    result: Literal["win", "loss"]
    user_score: int
    opponent_score: int
    created_at: datetime

    @field_serializer("created_at")
    def _ser_ts(self, v: datetime) -> str:
        return _format_iso_utc(v)


class CliStatuslineSnapshot(_StrictModel):
    pet_name: str
    species: str
    xp: int
    level: int
    evolution_stage: str
    latest_battle: Optional[CliStatuslineBattle]
    text: str


class PersistenceManifest(_StrictModel):
    postgres_tables: list[str]
    redis_keys: list[str]
    privacy_invariants: list[str]


router = APIRouter(tags=["gameplay"])


def _record_workout_response(
    *,
    payload: VerifiedWorkoutRequest,
    db: Session,
    user_id: str,
) -> VerifiedWorkoutResponse:
    pet = _get_pet(db, user_id)
    stats = _get_or_create_stats(db, user_id)
    if payload.client_workout_id:
        existing = db.get(Workout, payload.client_workout_id)
        if existing is not None:
            if existing.user_id != user_id:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="workout id already used")
            level = _level_from_xp(pet.xp)
            return VerifiedWorkoutResponse(
                workout_id=existing.workout_id,
                exercise=existing.exercise,  # type: ignore[arg-type]
                reps=existing.reps,
                verification=existing.verification,  # type: ignore[arg-type]
                xp_awarded=existing.xp_awarded,
                total_xp=pet.xp,
                evolution_stage=_stage_from_level(level),
                stat_updated=STAT_FOR_EXERCISE[existing.exercise],  # type: ignore[index]
                stats=PetStatsRecord(atk=stats.atk, defense=stats.defense, hp=stats.hp, spd=stats.spd),
                created_at=_as_utc(existing.created_at),
            )
    xp_awarded = min(10_000, payload.reps * XP_PER_REP[payload.exercise])
    stat_name = STAT_FOR_EXERCISE[payload.exercise]
    setattr(stats, stat_name, getattr(stats, stat_name) + payload.reps)
    stats.updated_at = _now()
    pet.xp += xp_awarded
    pet.updated_at = stats.updated_at
    workout = Workout(
        workout_id=payload.client_workout_id or _stable_id("workout", user_id, stats.updated_at.timestamp()),
        user_id=user_id,
        exercise=payload.exercise,
        reps=payload.reps,
        verification=payload.verification,
        xp_awarded=xp_awarded,
        created_at=stats.updated_at,
    )
    db.add(workout)
    db.commit()
    db.refresh(pet)
    db.refresh(stats)
    level = _level_from_xp(pet.xp)
    return VerifiedWorkoutResponse(
        workout_id=workout.workout_id,
        exercise=payload.exercise,
        reps=payload.reps,
        verification=payload.verification,
        xp_awarded=xp_awarded,
        total_xp=pet.xp,
        evolution_stage=_stage_from_level(level),
        stat_updated=stat_name,
        stats=PetStatsRecord(atk=stats.atk, defense=stats.defense, hp=stats.hp, spd=stats.spd),
        created_at=_as_utc(workout.created_at),
    )


@router.post("/v1/auth/{provider}/callback", response_model=AuthSession)
def auth_callback(provider: AuthProvider, payload: AuthRequest, db: DbDep) -> AuthSession:
    now = _now()
    user_id = _stable_id("user", provider, payload.provider_subject)
    identity = db.get(AuthIdentity, user_id)
    if identity is None:
        identity = AuthIdentity(
            user_id=user_id,
            provider=provider,
            provider_subject=payload.provider_subject,
            email=str(payload.email) if payload.email else None,
            created_at=now,
            last_login_at=now,
        )
        db.add(identity)
    else:
        identity.email = str(payload.email) if payload.email else identity.email
        identity.last_login_at = now
    db.commit()
    db.refresh(identity)
    return AuthSession(
        user_id=identity.user_id,
        provider=provider,
        email=identity.email,
        access_token=f"demo.{identity.user_id}",
        created_at=_as_utc(identity.created_at),
        last_login_at=_as_utc(identity.last_login_at),
    )


@router.post("/v1/workouts/verified", response_model=VerifiedWorkoutResponse, status_code=201)
def record_verified_workout(
    payload: VerifiedWorkoutRequest, db: DbDep, user_id: UserIdDep
) -> VerifiedWorkoutResponse:
    return _record_workout_response(payload=payload, db=db, user_id=user_id)


@router.post("/v1/healthkit/workouts/sync", response_model=HealthKitSyncResponse, status_code=201)
def sync_healthkit_workouts(
    payload: HealthKitSyncRequest, db: DbDep, user_id: UserIdDep
) -> HealthKitSyncResponse:
    synced: list[VerifiedWorkoutResponse] = []
    for workout in payload.workouts:
        synced.append(
            _record_workout_response(
                payload=VerifiedWorkoutRequest(
                    exercise=workout.exercise,
                    reps=workout.reps,
                    verification="wearable",
                    duration_seconds=workout.duration_seconds,
                    client_workout_id=f"healthkit_{workout.uuid}"[:64],
                ),
                db=db,
                user_id=user_id,
            )
        )
    pet = _get_pet(db, user_id)
    return HealthKitSyncResponse(synced=synced, total_xp=pet.xp)


@router.post("/v1/push/devices", response_model=PushDeviceRecord, status_code=201)
def register_push_device(
    payload: PushDeviceRequest, db: DbDep, user_id: UserIdDep
) -> PushDeviceRecord:
    if payload.platform == "ios" and payload.provider != "apns":
        raise HTTPException(status_code=422, detail="ios push devices must use apns")
    if payload.platform == "android" and payload.provider != "fcm":
        raise HTTPException(status_code=422, detail="android push devices must use fcm")
    if payload.platform == "web" and payload.provider != "web_push":
        raise HTTPException(status_code=422, detail="web push devices must use web_push")
    now = _now()
    device_id = _stable_id("push", payload.provider, payload.token)
    row = db.get(PushDevice, device_id)
    if row is None:
        row = PushDevice(
            device_id=device_id,
            user_id=user_id,
            platform=payload.platform,
            provider=payload.provider,
            token=payload.token,
            enabled=1,
            updated_at=now,
        )
        db.add(row)
    else:
        row.user_id = user_id
        row.platform = payload.platform
        row.provider = payload.provider
        row.token = payload.token
        row.enabled = 1
        row.updated_at = now
    db.commit()
    db.refresh(row)
    return PushDeviceRecord(
        device_id=row.device_id,
        platform=row.platform,  # type: ignore[arg-type]
        provider=row.provider,  # type: ignore[arg-type]
        enabled=bool(row.enabled),
        updated_at=_as_utc(row.updated_at),
    )


@router.post("/v1/friends/invites", response_model=FriendInviteRecord, status_code=201)
def create_friend_invite(
    payload: CreateInviteRequest, db: DbDep, user_id: UserIdDep
) -> FriendInviteRecord:
    if payload.recipient_user_id == user_id:
        raise HTTPException(status_code=422, detail="cannot invite self")
    now = _now()
    invite = FriendInvite(
        invite_id=_stable_id("invite", user_id, payload.recipient_user_id, now.timestamp()),
        sender_user_id=user_id,
        recipient_user_id=payload.recipient_user_id,
        status="pending",
        created_at=now,
        accepted_at=None,
    )
    db.add(invite)
    db.commit()
    db.refresh(invite)
    return _invite_record(invite)


@router.post("/v1/friends/invites/{invite_id}/accept", response_model=FriendshipRecord)
def accept_friend_invite(invite_id: str, db: DbDep, user_id: UserIdDep) -> FriendshipRecord:
    invite = db.get(FriendInvite, invite_id)
    if invite is None or invite.recipient_user_id != user_id:
        raise HTTPException(status_code=404, detail="invite not found")
    if invite.status != "accepted":
        invite.status = "accepted"
        invite.accepted_at = _now()
    user_a, user_b = _ordered_pair(invite.sender_user_id, invite.recipient_user_id)
    friendship_id = _stable_id("friendship", user_a, user_b)
    friendship = db.get(Friendship, friendship_id)
    if friendship is None:
        friendship = Friendship(
            friendship_id=friendship_id,
            user_a_id=user_a,
            user_b_id=user_b,
            created_at=invite.accepted_at or _now(),
        )
        db.add(friendship)
    db.commit()
    db.refresh(friendship)
    return _friendship_record(friendship, user_id)


@router.get("/v1/friends", response_model=FriendshipList)
def list_friends(db: DbDep, user_id: UserIdDep) -> FriendshipList:
    rows = (
        db.execute(
            select(Friendship).where(
                (Friendship.user_a_id == user_id) | (Friendship.user_b_id == user_id)
            )
        )
        .scalars()
        .all()
    )
    return FriendshipList(friends=[_friendship_record(row, user_id) for row in rows])


@router.post("/v1/matches/auto", response_model=BattleRecord, status_code=201)
def run_auto_match(db: DbDep, user_id: UserIdDep) -> BattleRecord:
    user_pet = _get_pet(db, user_id)
    user_stats = _get_or_create_stats(db, user_id)
    friendships = list_friends(db, user_id).friends
    if not friendships:
        raise HTTPException(status_code=404, detail="no friends available")

    opponent_id = friendships[0].friend_user_id
    opponent_pet = _get_pet(db, opponent_id)
    opponent_stats = _get_or_create_stats(db, opponent_id)
    seed = _stable_id("battle_seed", user_id, opponent_id, user_pet.xp, opponent_pet.xp)
    user_score = _score(user_pet, user_stats, seed)
    opponent_score = _score(opponent_pet, opponent_stats, seed)
    winner = user_id if user_score >= opponent_score else opponent_id
    now = _now()
    match = Match(
        match_id=_stable_id("match", user_id, opponent_id, seed),
        user_id=user_id,
        opponent_user_id=opponent_id,
        battle_id=_stable_id("battle", seed),
        status="matched",
        created_at=now,
        matched_at=now,
    )
    battle = Battle(
        battle_id=match.battle_id,
        user_id=user_id,
        opponent_user_id=opponent_id,
        winner_user_id=winner,
        seed=seed,
        user_score=user_score,
        opponent_score=opponent_score,
        created_at=now,
    )
    db.merge(match)
    db.merge(battle)
    channels: list[NotificationChannel] = ["desktop", "mobile", "web", "cli_statusline"]
    for recipient_id in (user_id, opponent_id):
        for channel in channels:
            db.add(NotificationDelivery(user_id=recipient_id, battle_id=battle.battle_id, channel=channel, created_at=now))
    db.commit()
    return _battle_record(battle, channels)


@router.get("/v1/battles/latest", response_model=BattleRecord)
def latest_battle(db: DbDep, user_id: UserIdDep) -> BattleRecord:
    battle = (
        db.execute(
            select(Battle)
            .where((Battle.user_id == user_id) | (Battle.opponent_user_id == user_id))
            .order_by(Battle.created_at.desc())
            .limit(1)
        )
        .scalar_one_or_none()
    )
    if battle is None:
        raise HTTPException(status_code=404, detail="no battle")
    channels = [
        row.channel
        for row in db.execute(
            select(NotificationDelivery).where(NotificationDelivery.battle_id == battle.battle_id)
        )
        .scalars()
        .all()
    ]
    return _battle_record(battle, channels)  # type: ignore[arg-type]


@router.get("/v1/cli/statusline", response_model=CliStatuslineSnapshot)
def cli_statusline_snapshot(db: DbDep, user_id: UserIdDep) -> CliStatuslineSnapshot:
    pet = _get_pet(db, user_id)
    level = _level_from_xp(pet.xp)
    battle = (
        db.execute(
            select(Battle)
            .where((Battle.user_id == user_id) | (Battle.opponent_user_id == user_id))
            .order_by(Battle.created_at.desc())
            .limit(1)
        )
        .scalar_one_or_none()
    )
    latest: Optional[CliStatuslineBattle] = None
    if battle is not None:
        if battle.user_id == user_id:
            opponent_id = battle.opponent_user_id
            user_score = battle.user_score
            opponent_score = battle.opponent_score
        else:
            opponent_id = battle.user_id
            user_score = battle.opponent_score
            opponent_score = battle.user_score
        latest = CliStatuslineBattle(
            battle_id=battle.battle_id,
            opponent_user_id=opponent_id,
            winner_user_id=battle.winner_user_id,
            result="win" if battle.winner_user_id == user_id else "loss",
            user_score=user_score,
            opponent_score=opponent_score,
            created_at=_as_utc(battle.created_at),
        )
    stage = _stage_from_level(level)
    battle_text = (
        f" | battle {latest.result} vs {latest.opponent_user_id} "
        f"{latest.user_score}-{latest.opponent_score}"
        if latest
        else ""
    )
    return CliStatuslineSnapshot(
        pet_name=pet.name,
        species=pet.species,
        xp=pet.xp,
        level=level,
        evolution_stage=stage,
        latest_battle=latest,
        text=f"{pet.name} Lv.{level} {stage} {pet.xp} XP{battle_text}",
    )


@router.get("/v1/storage/manifest", response_model=PersistenceManifest)
def storage_manifest() -> PersistenceManifest:
    return PersistenceManifest(
        postgres_tables=[
            "auth_identities",
            "pets",
            "pet_stats",
            "verified_workouts",
            "friend_invites",
            "friendships",
            "matches",
            "battles",
            "notification_deliveries",
            "push_devices",
            "coding_sessions",
            "turn_records",
            "prompt_suppressions",
        ],
        redis_keys=[
            "session:{session_id}:cache",
            "matchmaking:queue",
            "notifications:pending:{user_id}",
            "push:devices:{user_id}",
        ],
        privacy_invariants=[
            "camera video is processed client-side only",
            "verified workout payloads reject extra media fields",
            "backend persists rep counts and verification metadata, not raw frames",
        ],
    )


def _invite_record(invite: FriendInvite) -> FriendInviteRecord:
    return FriendInviteRecord(
        invite_id=invite.invite_id,
        sender_user_id=invite.sender_user_id,
        recipient_user_id=invite.recipient_user_id,
        status=invite.status,  # type: ignore[arg-type]
        created_at=_as_utc(invite.created_at),
        accepted_at=_as_utc(invite.accepted_at) if invite.accepted_at else None,
    )


def _friendship_record(friendship: Friendship, viewer_user_id: str) -> FriendshipRecord:
    friend_id = friendship.user_b_id if friendship.user_a_id == viewer_user_id else friendship.user_a_id
    return FriendshipRecord(
        friendship_id=friendship.friendship_id,
        friend_user_id=friend_id,
        created_at=_as_utc(friendship.created_at),
    )


def _battle_record(battle: Battle, channels: list[NotificationChannel]) -> BattleRecord:
    deduped_channels = list(dict.fromkeys(channels))
    return BattleRecord(
        battle_id=battle.battle_id,
        user_id=battle.user_id,
        opponent_user_id=battle.opponent_user_id,
        winner_user_id=battle.winner_user_id,
        seed=battle.seed,
        user_score=battle.user_score,
        opponent_score=battle.opponent_score,
        notification_channels=deduped_channels,
        created_at=_as_utc(battle.created_at),
    )


__all__ = [
    "AuthIdentity",
    "Battle",
    "FriendInvite",
    "Friendship",
    "Match",
    "NotificationDelivery",
    "PetStats",
    "PushDevice",
    "Workout",
    "gameplay_metadata",
    "get_current_user_id",
    "get_db",
    "router",
]
