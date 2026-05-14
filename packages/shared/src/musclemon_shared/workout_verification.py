"""
Workout verification domain models.

Python mirror of packages/shared/src/workout-verification.ts.
Wire format must stay byte-for-byte compatible — see README-workout-verification.md
for the parity contract.
"""

from __future__ import annotations

from enum import Enum
from typing import Annotated, Literal, Self, Union

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic.alias_generators import to_camel

WORKOUT_VERIFICATION_SCHEMA_VERSION = "1"
VERIFICATION_EVIDENCE_SCHEMA_VERSION = "1"

UUID_PATTERN = (
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)
ISO_UTC_PATTERN = r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$"

UuidString = Annotated[str, Field(pattern=UUID_PATTERN)]
IsoUtcString = Annotated[str, Field(pattern=ISO_UTC_PATTERN)]


class ProofMode(str, Enum):
    CAMERA = "camera"
    WEARABLE = "wearable"
    MANUAL_CONFIRM = "manual_confirm"


class VerificationStatus(str, Enum):
    PENDING = "pending"
    ACCEPTED = "accepted"
    REJECTED = "rejected"
    FAILED = "failed"


class ExerciseType(str, Enum):
    PUSHUP = "pushup"
    PLANK = "plank"
    SQUAT = "squat"
    BURPEE = "burpee"


class WearableValidationStatus(str, Enum):
    VALID = "valid"
    UNVERIFIED = "unverified"
    REJECTED = "rejected"


class ContractModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel,
        extra="forbid",
        populate_by_name=True,
        serialize_by_alias=True,
    )


class CameraVerificationEvidence(ContractModel):
    """
    Camera evidence summary.

    Raw frames, video, images, or biometric media are prohibited.
    """

    proof_mode: Literal[ProofMode.CAMERA] = ProofMode.CAMERA
    exercise_type: ExerciseType
    rep_count: int = Field(ge=0)
    duration_ms: int = Field(ge=0)
    confidence: float = Field(ge=0, le=1)
    down_threshold_deg: float = Field(gt=0)
    up_threshold_deg: float = Field(gt=0)
    verifier_version: str = Field(min_length=1, max_length=64)
    signed_client_result: str = Field(min_length=1)
    schema_version: Literal["1"] = VERIFICATION_EVIDENCE_SCHEMA_VERSION


class WearableVerificationEvidence(ContractModel):
    proof_mode: Literal[ProofMode.WEARABLE] = ProofMode.WEARABLE
    exercise_type: ExerciseType
    provider: str = Field(min_length=1, max_length=64)
    external_workout_id: str | None = Field(default=None, max_length=256)
    fingerprint: str | None = Field(default=None, max_length=64)
    rep_count: int | None = Field(default=None, ge=0)
    duration_ms: int = Field(ge=0)
    calories: float | None = Field(default=None, ge=0)
    validation_status: WearableValidationStatus
    schema_version: Literal["1"] = VERIFICATION_EVIDENCE_SCHEMA_VERSION

    @model_validator(mode="after")
    def _validate_identity(self) -> Self:
        if self.external_workout_id is None and self.fingerprint is None:
            raise ValueError("external_workout_id or fingerprint is required")
        return self


VerificationEvidence = Annotated[
    Union[CameraVerificationEvidence, WearableVerificationEvidence],
    Field(discriminator="proof_mode"),
]


class WorkoutVerification(ContractModel):
    verification_id: UuidString
    session_id: UuidString
    user_id: str = Field(min_length=1)
    proof_mode: ProofMode
    exercise_type: ExerciseType
    requested_target: int = Field(gt=0)
    evidence: VerificationEvidence
    status: VerificationStatus
    rejection_reason: str | None = Field(default=None, max_length=512)
    accepted_at: IsoUtcString | None = None
    xp_event_id: UuidString | None = None
    created_at: IsoUtcString
    schema_version: Literal["1"] = WORKOUT_VERIFICATION_SCHEMA_VERSION

    @model_validator(mode="after")
    def _validate_status(self) -> Self:
        if self.status == VerificationStatus.ACCEPTED:
            if self.accepted_at is None:
                raise ValueError("accepted_at is required when status is accepted")
            if self.xp_event_id is None:
                raise ValueError("xp_event_id is required when status is accepted")
        elif self.xp_event_id is not None:
            raise ValueError("xp_event_id must be None unless status is accepted")

        if (
            self.status != VerificationStatus.REJECTED
            and self.rejection_reason is not None
        ):
            raise ValueError("rejection_reason must be None unless status is rejected")
        return self


class WorkoutVerificationSubmitRequest(ContractModel):
    verification_id: UuidString
    session_id: UuidString
    proof_mode: ProofMode
    exercise_type: ExerciseType
    requested_target: int = Field(gt=0)
    evidence: VerificationEvidence
