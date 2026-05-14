"""Pet status + notification-event HTTP endpoints.

Implements Seed AC 10002 Sub-AC 4: the desktop menu-bar app fetches its
live pet status from the backend (instead of rendering a hard-coded demo
pet) and reports user acknowledgements / dismissals of exercise prompts
back to the server. The same shape will later feed the web dashboard and
the mobile push pipeline — keeping persistence on the server is what
lets a workout verified on mobile show up in the desktop popover within
the 5 s budget the Seed exit conditions require.

Why this module is self-contained — same pattern as ``app.snooze`` /
``app.sessions``:

* It carries its own SQLAlchemy declarative base. The parent ``main.py``
  either shares one base across modules or calls
  ``pet_metadata.create_all(bind=engine)`` to create the tables
  alongside its own.
* It exposes ``get_db`` and ``get_current_user_id`` as override hooks so
  tests and the parent app can inject real implementations.
* It is import-side-effect-free.

Endpoint surface:

* ``GET    /v1/pets/me``                — read the current user's pet
* ``POST   /v1/pets/me``                — initialise / replace a pet
* ``POST   /v1/pets/me/grant-xp``       — grant XP (used by the
                                          workout-verification pipeline;
                                          exposed here so the desktop can
                                          poll the pet after a workout
                                          and see the new XP total).
* ``POST   /v1/notifications/events``   — record an ack / dismissal of an
                                          exercise prompt. The desktop
                                          app posts here when the user
                                          clicks or closes a notification.
* ``GET    /v1/notifications/events``   — recent events for the current
                                          user; useful for tests and for
                                          the dashboard's "recent prompts"
                                          panel.

Ownership: as with sessions / snooze, a pet that exists but belongs to a
different user is indistinguishable from "no pet" — we deliberately do
not leak existence across users.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated, Any, Iterator, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator
from sqlalchemy import (
    BigInteger,
    DateTime,
    Integer,
    String,
    select,
)
from sqlalchemy.orm import (
    DeclarativeBase,
    Mapped,
    Session,
    mapped_column,
)


# ---------------------------------------------------------------------------
# Constants — must mirror packages/shared/src/pet.ts
# ---------------------------------------------------------------------------

XP_PER_LEVEL: int = 100
STAGE_TRAINEE_MIN_LEVEL: int = 10
STAGE_CHAMPION_MIN_LEVEL: int = 25

# Base HP for a level-1 pet; each additional level adds HP_PER_LEVEL.
# Squats drive HP in the full workout-stats pipeline (see Seed constraint
# "squats → HP"). Until per-exercise-type tracking is wired in, we derive
# a deterministic base HP from level so every client shows a consistent
# non-zero value from the first GET.
BASE_HP: int = 100
HP_PER_LEVEL: int = 10


def _hp_from_level(level: int) -> int:
    """Minimum HP is BASE_HP (level 1). Grows linearly with level."""
    return BASE_HP + (level - 1) * HP_PER_LEVEL

EvolutionStage = Literal["hatchling", "trainee", "champion"]
NotificationAction = Literal["acknowledged", "dismissed"]


def _level_from_xp(xp: int) -> int:
    """Mirror of ``levelFromXp`` in packages/shared/src/pet.ts.

    Level 1 is the floor; XP <= 0 always reports level 1 so a freshly
    created pet shows a coherent label even before its first workout.
    """
    if xp <= 0:
        return 1
    return xp // XP_PER_LEVEL + 1


def _stage_from_level(level: int) -> EvolutionStage:
    if level >= STAGE_CHAMPION_MIN_LEVEL:
        return "champion"
    if level >= STAGE_TRAINEE_MIN_LEVEL:
        return "trainee"
    return "hatchling"


# ---------------------------------------------------------------------------
# Declarative base + ORM models
# ---------------------------------------------------------------------------


class PetBase(DeclarativeBase):
    """Local declarative base — see ``app.snooze`` / ``app.sessions`` for
    the same integration pattern. Parent app should either share a base
    across modules or call ``pet_metadata.create_all(bind=engine)``.
    """


pet_metadata = PetBase.metadata


class Pet(PetBase):
    """One row per user-owned pet. The PoC ships at most one pet per user;
    the schema permits a future multi-pet feature without a migration by
    swapping ``pet_id`` from a derived value to a real primary key.
    """

    __tablename__ = "pets"

    pet_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(128), index=True, unique=True, nullable=False
    )
    name: Mapped[str] = mapped_column(String(64), nullable=False)
    species: Mapped[str] = mapped_column(String(64), nullable=False)
    xp: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )


class NotificationEvent(PetBase):
    """One row per ``notification`` ack / dismissal.

    ``notification_id`` is the uuid generated by the desktop dispatcher
    (the same one that lands as the OS notification ``tag``). ``user_id``
    is the receiver — the foreign-key target is the auth identity rather
    than the ``pets`` row because the same user can ack notifications
    that arrived before they had a pet (e.g. during onboarding).
    """

    __tablename__ = "notification_events"

    event_id: Mapped[int] = mapped_column(
        BigInteger().with_variant(Integer, "sqlite"),
        primary_key=True,
        autoincrement=True,
    )
    user_id: Mapped[str] = mapped_column(String(128), index=True, nullable=False)
    notification_id: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    action: Mapped[str] = mapped_column(String(16), nullable=False)
    trigger: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    received_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )


# ---------------------------------------------------------------------------
# Dependency hooks — parent app overrides via ``app.dependency_overrides``.
# ---------------------------------------------------------------------------


def get_db() -> Iterator[Session]:  # pragma: no cover - placeholder
    raise NotImplementedError(
        "pet.get_db must be overridden via app.dependency_overrides "
        "before the pet router is used."
    )


def get_current_user_id() -> str:  # pragma: no cover - placeholder
    raise NotImplementedError(
        "pet.get_current_user_id must be overridden via "
        "app.dependency_overrides before the pet router is used."
    )


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(dt: Optional[datetime]) -> Optional[datetime]:
    """Same SQLite tz-stripping workaround used in app.snooze / app.sessions."""
    if dt is None or dt.tzinfo is not None:
        return dt
    return dt.replace(tzinfo=timezone.utc)


def _coerce_utc_datetime(value: Any) -> datetime:
    """Accept either an aware ``datetime`` or an ISO 8601 string and
    return a UTC-aware datetime. Mirrors the validator pattern in
    ``app.session_schemas`` so prompt-event payloads are normalised the
    same way coding_session payloads are.
    """
    if isinstance(value, datetime):
        if value.tzinfo is None:
            raise ValueError("datetime must be timezone-aware UTC")
        return value.astimezone(timezone.utc)
    if isinstance(value, str):
        s = value
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(s)
        except ValueError as exc:
            raise ValueError(f"invalid ISO 8601 timestamp: {value}") from exc
        if dt.tzinfo is None:
            raise ValueError("timestamp must include timezone offset")
        return dt.astimezone(timezone.utc)
    raise ValueError("must be a datetime or ISO 8601 string")


def _format_iso_utc(dt: datetime) -> str:
    if dt.tzinfo is None:
        raise ValueError("datetime must be timezone-aware")
    iso = dt.astimezone(timezone.utc).isoformat()
    return iso[: -len("+00:00")] + "Z" if iso.endswith("+00:00") else iso


# ---------------------------------------------------------------------------
# Pydantic models
# ---------------------------------------------------------------------------


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class PetStatus(_StrictModel):
    """Wire-form pet status. The desktop popover renders these fields
    directly; the level / evolution_stage / xp_in_current_level / xp_to_next_level
    fields are derived server-side so every client agrees on the breakpoints
    even if a client's TS bundle is stale.

    ``hp`` is the pet's current hit-points, derived from level until the
    full per-exercise-type stats pipeline is wired in (squats drive HP per
    the Seed constraint; see ``_hp_from_level``).
    """

    pet_id: str
    name: str
    species: str
    xp: int = Field(ge=0)
    hp: int = Field(ge=1)
    level: int = Field(ge=1)
    evolution_stage: EvolutionStage
    xp_in_current_level: int = Field(ge=0)
    xp_to_next_level: int = Field(ge=1)
    created_at: datetime
    updated_at: datetime

    @field_serializer("created_at", "updated_at")
    def _ser_ts(self, v: datetime) -> str:
        return _format_iso_utc(v)


class PetStatusBrief(_StrictModel):
    """Slim pet status payload returned by ``GET /api/pet/status``.

    Contains the three fields called out in Sub-AC 2b-i: ``hp``, ``xp``,
    and ``evolution_stage``. Clients that only need these fields (e.g.
    CLI status-line renderers) can use this leaner response rather than
    the full ``PetStatus`` shape.
    """

    hp: int = Field(ge=1)
    xp: int = Field(ge=0)
    evolution_stage: EvolutionStage


class CreatePetRequest(_StrictModel):
    """Body for POST /v1/pets/me. ``xp`` is optional so the standard onboarding
    path (a brand-new account with zero XP) does not need to send it."""

    name: str = Field(min_length=1, max_length=64)
    species: str = Field(min_length=1, max_length=64)
    xp: int = Field(default=0, ge=0)


class GrantXpRequest(_StrictModel):
    amount: int = Field(ge=1, le=10_000)
    """Cap intentionally generous to allow batched wearable sync grants
    while still rejecting nonsense input."""


class NotificationEventRequest(_StrictModel):
    """Body for POST /v1/notifications/events. ``occurred_at`` is the
    epoch the user actually clicked / dismissed; the server records its
    own ``received_at`` separately so we can reason about CLI-host clock
    skew during debugging."""

    notification_id: str = Field(min_length=1, max_length=64)
    action: NotificationAction
    occurred_at: datetime
    trigger: Optional[str] = Field(default=None, max_length=32)

    @field_validator("occurred_at", mode="before")
    @classmethod
    def _coerce_occurred(cls, v: Any) -> datetime:
        return _coerce_utc_datetime(v)


class NotificationEventRecord(_StrictModel):
    notification_id: str
    action: NotificationAction
    trigger: Optional[str]
    occurred_at: datetime
    received_at: datetime

    @field_serializer("occurred_at", "received_at")
    def _ser_ts(self, v: datetime) -> str:
        return _format_iso_utc(v)


class NotificationEventList(_StrictModel):
    events: List[NotificationEventRecord]


# ---------------------------------------------------------------------------
# Conversion helpers
# ---------------------------------------------------------------------------


def _to_pet_status(p: Pet) -> PetStatus:
    level = _level_from_xp(p.xp)
    xp_in_level = max(0, p.xp) % XP_PER_LEVEL if p.xp > 0 else 0
    xp_to_next = XP_PER_LEVEL - xp_in_level
    return PetStatus.model_validate(
        {
            "pet_id": p.pet_id,
            "name": p.name,
            "species": p.species,
            "xp": p.xp,
            "hp": _hp_from_level(level),
            "level": level,
            "evolution_stage": _stage_from_level(level),
            "xp_in_current_level": xp_in_level,
            "xp_to_next_level": xp_to_next,
            "created_at": _as_utc(p.created_at),
            "updated_at": _as_utc(p.updated_at),
        }
    )


def _to_event_record(e: NotificationEvent) -> NotificationEventRecord:
    return NotificationEventRecord.model_validate(
        {
            "notification_id": e.notification_id,
            "action": e.action,
            "trigger": e.trigger,
            "occurred_at": _as_utc(e.occurred_at),
            "received_at": _as_utc(e.received_at),
        }
    )


# ---------------------------------------------------------------------------
# Router
# ---------------------------------------------------------------------------


router = APIRouter(tags=["pets"])

DbDep = Annotated[Session, Depends(get_db)]
UserIdDep = Annotated[str, Depends(get_current_user_id)]


def _load_pet(db: Session, user_id: str) -> Optional[Pet]:
    return db.execute(select(Pet).where(Pet.user_id == user_id)).scalar_one_or_none()


@router.get("/v1/pets/me", response_model=PetStatus)
def read_pet(db: DbDep, user_id: UserIdDep) -> PetStatus:
    pet = _load_pet(db, user_id)
    if pet is None:
        # Surface "no pet yet" as 404 rather than an empty 200 body so
        # the desktop client can render the empty-state popover without
        # ambiguity. Same indistinguishable-not-found pattern the other
        # routers use.
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="no pet")
    return _to_pet_status(pet)


@router.get("/api/pet/status", response_model=PetStatusBrief)
def read_pet_status(db: DbDep, user_id: UserIdDep) -> PetStatusBrief:
    """Slim status endpoint: returns the authenticated user's current pet
    ``hp``, ``xp``, and ``evolution_stage`` as JSON.

    This is the canonical Sub-AC 2b-i endpoint. CLI status-line renderers
    and lightweight polling clients should prefer this over ``GET /v1/pets/me``
    because the payload is smaller and field-stable.

    Returns 404 with ``{"detail": "no pet"}`` when the user has not yet
    created a pet.
    """
    pet = _load_pet(db, user_id)
    if pet is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="no pet")
    full = _to_pet_status(pet)
    return PetStatusBrief(hp=full.hp, xp=full.xp, evolution_stage=full.evolution_stage)


@router.post(
    "/v1/pets/me",
    response_model=PetStatus,
    status_code=status.HTTP_201_CREATED,
)
def create_or_replace_pet(
    payload: CreatePetRequest, db: DbDep, user_id: UserIdDep
) -> PetStatus:
    """Create a new pet for the current user, or replace the existing
    one. The desktop's bootstrap path uses POST then GET (the GET is
    what the popover keeps polling); the replace semantics mean a hung
    test that double-creates does not 409 the suite into a stuck state.
    """
    now = _now()
    pet = _load_pet(db, user_id)
    if pet is None:
        pet = Pet(
            pet_id=f"pet_{user_id}",
            user_id=user_id,
            name=payload.name,
            species=payload.species,
            xp=payload.xp,
            created_at=now,
            updated_at=now,
        )
        db.add(pet)
    else:
        pet.name = payload.name
        pet.species = payload.species
        pet.xp = payload.xp
        pet.updated_at = now
    db.commit()
    db.refresh(pet)
    return _to_pet_status(pet)


@router.post("/v1/pets/me/grant-xp", response_model=PetStatus)
def grant_xp(payload: GrantXpRequest, db: DbDep, user_id: UserIdDep) -> PetStatus:
    pet = _load_pet(db, user_id)
    if pet is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="no pet")
    pet.xp = pet.xp + payload.amount
    pet.updated_at = _now()
    db.commit()
    db.refresh(pet)
    return _to_pet_status(pet)


@router.post(
    "/v1/notifications/events",
    response_model=NotificationEventRecord,
    status_code=status.HTTP_201_CREATED,
)
def record_notification_event(
    payload: NotificationEventRequest, db: DbDep, user_id: UserIdDep
) -> NotificationEventRecord:
    """Record an ack / dismissal of a prompt notification. Returns the
    persisted record so the client can reconcile against its local
    state if needed.

    The route is **append-only** — repeated POSTs with the same
    notification_id are kept rather than coalesced. The desktop client
    de-dupes locally (see ``prompt-notifier.ts``) but the server keeps
    every event so a future audit / analytics query can answer "how
    many times did the user click 'Start workout' before completing one?".
    """
    received = _now()
    row = NotificationEvent(
        user_id=user_id,
        notification_id=payload.notification_id,
        action=payload.action,
        trigger=payload.trigger,
        occurred_at=payload.occurred_at,
        received_at=received,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return _to_event_record(row)


@router.get("/v1/notifications/events", response_model=NotificationEventList)
def list_notification_events(
    db: DbDep,
    user_id: UserIdDep,
    limit: int = Query(default=50, ge=1, le=500),
) -> NotificationEventList:
    rows = (
        db.execute(
            select(NotificationEvent)
            .where(NotificationEvent.user_id == user_id)
            .order_by(NotificationEvent.event_id.desc())
            .limit(limit)
        )
        .scalars()
        .all()
    )
    return NotificationEventList(events=[_to_event_record(r) for r in rows])


__all__ = [
    "BASE_HP",
    "CreatePetRequest",
    "GrantXpRequest",
    "HP_PER_LEVEL",
    "NotificationAction",
    "NotificationEvent",
    "NotificationEventList",
    "NotificationEventRecord",
    "NotificationEventRequest",
    "Pet",
    "PetBase",
    "PetStatus",
    "PetStatusBrief",
    "STAGE_CHAMPION_MIN_LEVEL",
    "STAGE_TRAINEE_MIN_LEVEL",
    "XP_PER_LEVEL",
    "create_or_replace_pet",
    "get_current_user_id",
    "get_db",
    "grant_xp",
    "list_notification_events",
    "pet_metadata",
    "read_pet",
    "read_pet_status",
    "record_notification_event",
    "router",
]
