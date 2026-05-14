/**
 * Tests for privacy-preserving workout verification schemas.
 * Uses fixed timestamps and UUIDs so the tests have no ambient time dependency.
 */

import { describe, it, expect } from "vitest";

import {
  CameraVerificationEvidenceSchema,
  VERIFICATION_EVIDENCE_SCHEMA_VERSION,
  WORKOUT_VERIFICATION_SCHEMA_VERSION,
  WearableVerificationEvidenceSchema,
  WorkoutVerificationSchema,
  validateWorkoutVerification,
  type CameraVerificationEvidence,
  type WearableVerificationEvidence,
  type WorkoutVerification,
} from "./workout-verification";

const VERIFICATION_ID = "11111111-2222-4333-8444-555555555555";
const SESSION_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const XP_EVENT_ID = "12345678-90ab-4cde-8f01-234567890abc";
const CREATED_AT = "2026-05-07T04:00:00Z";
const ACCEPTED_AT = "2026-05-07T04:01:00Z";

const validCameraEvidence = (): CameraVerificationEvidence => ({
  proofMode: "camera",
  exerciseType: "pushup",
  repCount: 20,
  durationMs: 60_000,
  confidence: 0.94,
  downThresholdDeg: 90,
  upThresholdDeg: 150,
  verifierVersion: "client-verifier-1.0.0",
  signedClientResult: "signed.payload",
  schemaVersion: VERIFICATION_EVIDENCE_SCHEMA_VERSION,
});

const validWearableEvidence = (): WearableVerificationEvidence => ({
  proofMode: "wearable",
  exerciseType: "squat",
  provider: "garmin",
  externalWorkoutId: "workout-123",
  fingerprint: null,
  repCount: 30,
  durationMs: 120_000,
  calories: 80,
  validationStatus: "valid",
  schemaVersion: VERIFICATION_EVIDENCE_SCHEMA_VERSION,
});

const validVerification = (): WorkoutVerification => ({
  verificationId: VERIFICATION_ID,
  sessionId: SESSION_ID,
  userId: "user-1",
  proofMode: "camera",
  exerciseType: "pushup",
  requestedTarget: 20,
  evidence: validCameraEvidence(),
  status: "pending",
  rejectionReason: null,
  acceptedAt: null,
  xpEventId: null,
  createdAt: CREATED_AT,
  schemaVersion: WORKOUT_VERIFICATION_SCHEMA_VERSION,
});

describe("verification evidence schemas", () => {
  it("parses valid camera evidence", () => {
    expect(CameraVerificationEvidenceSchema.safeParse(validCameraEvidence()).success).toBe(
      true,
    );
  });

  it("parses valid wearable evidence", () => {
    expect(
      WearableVerificationEvidenceSchema.safeParse(validWearableEvidence()).success,
    ).toBe(true);
  });

  it("rejects raw camera media fields", () => {
    const result = CameraVerificationEvidenceSchema.safeParse({
      ...validCameraEvidence(),
      rawVideoUrl: "https://example.invalid/video.mp4",
    });
    expect(result.success).toBe(false);
  });

  it("rejects wearable evidence with no external identity", () => {
    const result = WearableVerificationEvidenceSchema.safeParse({
      ...validWearableEvidence(),
      externalWorkoutId: null,
      fingerprint: null,
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.find((issue) => issue.path.join(".") === "fingerprint"))
        .toBeDefined();
    }
  });
});

describe("workout verification schema", () => {
  it("rejects accepted verification without acceptedAt", () => {
    const result = WorkoutVerificationSchema.safeParse({
      ...validVerification(),
      status: "accepted",
      acceptedAt: null,
      xpEventId: XP_EVENT_ID,
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.find((issue) => issue.path.join(".") === "acceptedAt"))
        .toBeDefined();
    }
  });

  it("accepts accepted verification with acceptedAt and xpEventId", () => {
    const result = WorkoutVerificationSchema.safeParse({
      ...validVerification(),
      status: "accepted",
      acceptedAt: ACCEPTED_AT,
      xpEventId: XP_EVENT_ID,
    });
    expect(result.success).toBe(true);
  });

  it("accepts rejected verification with a rejection reason", () => {
    const result = WorkoutVerificationSchema.safeParse({
      ...validVerification(),
      status: "rejected",
      rejectionReason: "camera confidence below threshold",
    });
    expect(result.success).toBe(true);
  });

  it("rejects pending verification with a rejection reason", () => {
    const result = WorkoutVerificationSchema.safeParse({
      ...validVerification(),
      status: "pending",
      rejectionReason: "not yet evaluated",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.find(
          (issue) => issue.path.join(".") === "rejectionReason",
        ),
      ).toBeDefined();
    }
  });
});

describe("validateWorkoutVerification", () => {
  it("returns the project-standard ValidationResult shape", () => {
    const ok = validateWorkoutVerification(validVerification());
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.verificationId).toBe(VERIFICATION_ID);
    }

    const bad = validateWorkoutVerification({
      ...validVerification(),
      verificationId: "not-a-uuid",
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(Array.isArray(bad.issues)).toBe(true);
      expect(bad.issues.length).toBeGreaterThan(0);
      expect(bad.issues[0]).toEqual({
        path: expect.any(String),
        message: expect.any(String),
      });
    }
  });
});
