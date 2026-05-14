from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
from typing import Annotated, Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

UUID_V4_PATTERN = (
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-"
    r"[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$"
)
SHA256_HEX_PATTERN = r"^[0-9a-f]{64}$"

UuidV4String = Annotated[str, Field(pattern=UUID_V4_PATTERN)]
MetadataKey = Annotated[str, Field(max_length=256)]
MetadataValue = Annotated[str, Field(max_length=256)]
AgentMetadata = Annotated[dict[MetadataKey, MetadataValue], Field(max_length=32)]


class AgentType(str, Enum):
    CLAUDE_CODE = "claude_code"
    CODEX_CLI = "codex_cli"


class IdleState(str, Enum):
    ACTIVE = "active"
    IDLE = "idle"
    ENDED = "ended"


class TurnRole(str, Enum):
    USER = "user"
    ASSISTANT = "assistant"
    TOOL = "tool"


class TriggerKind(str, Enum):
    NO_ACTION = "no_action"
    CUMULATIVE_TIME = "cumulative_time"
    TURN_COUNT = "turn_count"
    MANUAL = "manual"


class ContractModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TriggerSettings(ContractModel):
    no_action_seconds: int | None = Field(default=600, gt=0)
    cumulative_seconds: int | None = Field(default=3000, gt=0)
    turn_count_threshold: int | None = Field(default=None, ge=1)
    manual_enabled: bool = True


class UtcDatetimeMixin:
    # Accept any timezone-aware datetime and normalize it to UTC. Naive datetimes
    # are rejected so every validated model represents an unambiguous instant.
    @field_validator("started_at", "last_activity_at", "ended_at", check_fields=False)
    @classmethod
    def _require_aware_utc(cls, value: datetime | None) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("datetime must be timezone-aware")
        return value.astimezone(timezone.utc)


class CodingSession(UtcDatetimeMixin, ContractModel):
    session_id: UuidV4String
    user_id: str = Field(min_length=1)
    agent_type: AgentType
    agent_version: str | None = Field(default=None, max_length=64)
    host_id: str = Field(min_length=1, max_length=128)
    started_at: datetime
    last_activity_at: datetime
    ended_at: datetime | None = None
    idle_state: IdleState = IdleState.ACTIVE
    cumulative_active_seconds: int = Field(default=0, ge=0)
    turn_count: int = Field(default=0, ge=0)
    triggers: TriggerSettings = Field(default_factory=TriggerSettings)
    agent_metadata: AgentMetadata = Field(default_factory=dict)

    @model_validator(mode="after")
    def _validate_timeline(self) -> Self:
        if self.last_activity_at < self.started_at:
            raise ValueError("last_activity_at must be greater than or equal to started_at")
        if self.ended_at is not None:
            if self.ended_at < self.started_at:
                raise ValueError("ended_at must be greater than or equal to started_at")
            if self.ended_at < self.last_activity_at:
                raise ValueError("ended_at must be greater than or equal to last_activity_at")
        if self.idle_state == IdleState.ENDED and self.ended_at is None:
            raise ValueError("ended_at is required when idle_state is ended")
        return self


class Turn(UtcDatetimeMixin, ContractModel):
    turn_id: UuidV4String
    session_id: UuidV4String
    turn_index: int = Field(ge=0)
    role: TurnRole
    started_at: datetime
    ended_at: datetime | None = None
    duration_ms: int | None = Field(default=None, ge=0)
    prompt_hash: str | None = Field(default=None, pattern=SHA256_HEX_PATTERN)
    tool_name: str | None = Field(default=None, max_length=128)
    agent_metadata: AgentMetadata = Field(default_factory=dict)

    @model_validator(mode="after")
    def _validate_turn(self) -> Self:
        if self.ended_at is not None and self.ended_at < self.started_at:
            raise ValueError("ended_at must be greater than or equal to started_at")
        if self.role == TurnRole.TOOL:
            if self.tool_name is None:
                raise ValueError("tool_name is required when role is tool")
        elif self.tool_name is not None:
            raise ValueError("tool_name must be None unless role is tool")
        return self
