"""Runnable FastAPI app for local Musclemon development."""

from __future__ import annotations

import os
import sys
from collections.abc import Iterator

from fastapi import Depends, FastAPI, Header, HTTPException, status
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import gameplay, pet, sessions, snooze


def _make_engine(database_url: str):
    connect_args = {"check_same_thread": False} if database_url.startswith("sqlite") else {}
    kwargs = {"connect_args": connect_args}
    if database_url in {"sqlite://", "sqlite:///:memory:"}:
        kwargs["poolclass"] = StaticPool
    return create_engine(database_url, **kwargs)


DATABASE_URL = os.getenv("MUSCLEMON_DATABASE_URL", "sqlite:///./musclemon.dev.sqlite3")
engine = _make_engine(DATABASE_URL)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def get_current_user_id(authorization: str | None = Header(default=None)) -> str:
    if not authorization:
        return os.getenv("MUSCLEMON_DEV_USER_ID", "dev-user")
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="invalid bearer token")
    if token.startswith("demo."):
        return token.removeprefix("demo.")
    return token


def create_app(*, create_tables: bool = True, database_url: str | None = None) -> FastAPI:
    app_engine = _make_engine(database_url) if database_url else engine
    app_session_local = sessionmaker(bind=app_engine, autoflush=False, autocommit=False)

    def app_get_db() -> Iterator[Session]:
        db = app_session_local()
        try:
            yield db
        finally:
            db.close()

    if create_tables:
        pet.pet_metadata.create_all(app_engine)
        sessions.sessions_metadata.create_all(app_engine)
        snooze.snooze_metadata.create_all(app_engine)
        gameplay.gameplay_metadata.create_all(app_engine)
    app = FastAPI(title="Musclemon API", version="0.0.0")
    app.include_router(pet.router)
    app.include_router(sessions.router)
    app.include_router(snooze.router)
    app.include_router(gameplay.router)
    for module in (pet, sessions, snooze, gameplay):
        app.dependency_overrides[module.get_db] = app_get_db
        app.dependency_overrides[module.get_current_user_id] = get_current_user_id
    return app


app = create_app(
    database_url="sqlite://" if "pytest" in sys.modules else None,
)


__all__ = ["app", "create_app", "get_current_user_id", "get_db"]
