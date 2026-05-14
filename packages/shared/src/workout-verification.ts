/**
 * Workout verification schemas shared between camera / wearable clients and
 * the backend XP grant pipeline.
 *
 * Why this lives in `packages/shared`:
 *   The desktop / web / mobile clients submit privacy-preserving proof
 *   summaries, and the backend validates the same wire shape before granting
 *   XP. Keeping the schema versioned here lets every surface reject unknown
 *   or stale verification payloads consistently.
 *
 * Privacy constraints:
 *   * Camera verification is processed client-side only.
 *   * Raw frames, video, images, reconstructable landmarks, or biometric
 *     media must never be uploaded, stored, or represented in this schema.
 *   * Persisted camera evidence is limited to derived counts, thresholds,
 *     confidence, duration, verifier version, and a signed client result.
 *   * XP grants must link back to an accepted workout verification or
 *     accepted wearable sync through `xpEventId`.
 *
 * Domain mapping (from the Seed ontology):
 *   * `workout_verification` → WorkoutVerification
 *   * `camera_verification`  → CameraVerificationEvidence
 *   * `wearable_sync`        → WearableVerificationEvidence
 */

import { z } from "zod";
// Type-only reuse avoids a runtime dependency while preserving the standard result shape.
import type { ValidationIssue, ValidationResult } from "./session";

// ---------------------------------------------------------------------------
// Schema versions and enums
// ---------------------------------------------------------------------------

export const WORKOUT_VERIFICATION_SCHEMA_VERSION = "1" as const;
export const VERIFICATION_EVIDENCE_SCHEMA_VERSION = "1" as const;
export const PROOF_MODES = ["camera", "wearable", "manual_confirm"] as const;
export const VERIFICATION_STATUSES = [
  "pending",
  "accepted",
  "rejected",
  "failed",
] as const;

// Kept self-contained and consistent with rep-counter.ts to avoid circular deps.
export const EXERCISE_TYPES = ["pushup", "plank", "squat", "burpee"] as const;

export type ProofMode = (typeof PROOF_MODES)[number];
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];
export type ExerciseType = (typeof EXERCISE_TYPES)[number];

// ---------------------------------------------------------------------------
// Evidence schemas
// ---------------------------------------------------------------------------

/**
 * Raw camera frames, video, images, or any media that can reconstruct
 * biometric data are PROHIBITED and must never appear in this schema.
 */
export const CameraVerificationEvidenceSchema = z
  .object({
    proofMode: z.literal("camera"),
    exerciseType: z.enum(EXERCISE_TYPES),
    repCount: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative(),
    confidence: z.number().min(0).max(1),
    downThresholdDeg: z.number().positive(),
    upThresholdDeg: z.number().positive(),
    verifierVersion: z.string().min(1).max(64),
    signedClientResult: z.string().min(1),
    schemaVersion: z.literal(VERIFICATION_EVIDENCE_SCHEMA_VERSION),
  })
  .strict();

const WearableVerificationEvidenceBaseSchema = z
  .object({
    proofMode: z.literal("wearable"),
    exerciseType: z.enum(EXERCISE_TYPES),
    provider: z.string().min(1).max(64),
    externalWorkoutId: z.string().max(256).nullable(),
    fingerprint: z.string().max(64).nullable(),
    repCount: z.number().int().nonnegative().nullable(),
    durationMs: z.number().int().nonnegative(),
    calories: z.number().nonnegative().nullable(),
    validationStatus: z.enum(["valid", "unverified", "rejected"]),
    schemaVersion: z.literal(VERIFICATION_EVIDENCE_SCHEMA_VERSION),
  })
  .strict();

function requireWearableIdentity(
  evidence: z.infer<typeof WearableVerificationEvidenceBaseSchema>,
  ctx: z.RefinementCtx,
): void {
  if (evidence.externalWorkoutId === null && evidence.fingerprint === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["fingerprint"],
      message: "externalWorkoutId or fingerprint is required",
    });
  }
}

export const WearableVerificationEvidenceSchema =
  WearableVerificationEvidenceBaseSchema.superRefine(requireWearableIdentity);

export const VerificationEvidenceSchema = z
  .discriminatedUnion("proofMode", [
    CameraVerificationEvidenceSchema,
    WearableVerificationEvidenceBaseSchema,
  ])
  .superRefine((evidence, ctx) => {
    if (evidence.proofMode === "wearable") {
      requireWearableIdentity(evidence, ctx);
    }
  });

// ---------------------------------------------------------------------------
// Top-level verification schema
// ---------------------------------------------------------------------------

const isoUtcString = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/,
    "must be an ISO 8601 UTC timestamp ending in Z",
  )
  .refine((s) => Number.isFinite(Date.parse(s)), {
    message: "must be a valid calendar date",
  });

/**
 * Backend APIs reject `manual_confirm` as the sole proof mode; this field is
 * retained only for supplemental tracking and must never grant XP by itself.
 */
export const WorkoutVerificationSchema = z
  .object({
    verificationId: z.string().uuid(),
    sessionId: z.string().uuid(),
    userId: z.string().min(1),
    proofMode: z.enum(PROOF_MODES),
    exerciseType: z.enum(EXERCISE_TYPES),
    requestedTarget: z.number().int().positive(),
    evidence: VerificationEvidenceSchema,
    status: z.enum(VERIFICATION_STATUSES),
    rejectionReason: z.string().max(512).nullable(),
    acceptedAt: isoUtcString.nullable(),
    xpEventId: z.string().uuid().nullable(),
    createdAt: isoUtcString,
    schemaVersion: z.literal(WORKOUT_VERIFICATION_SCHEMA_VERSION),
  })
  .strict()
  .superRefine((verification, ctx) => {
    if (verification.status === "accepted") {
      if (verification.acceptedAt === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["acceptedAt"],
          message: "acceptedAt is required when status is accepted",
        });
      }
      if (verification.xpEventId === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["xpEventId"],
          message: "xpEventId is required when status is accepted",
        });
      }
    } else if (verification.xpEventId !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["xpEventId"],
        message: "xpEventId must be null unless status is accepted",
      });
    }

    if (
      verification.status !== "rejected" &&
      verification.rejectionReason !== null
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rejectionReason"],
        message: "rejectionReason must be null unless status is rejected",
      });
    }
  });

export type CameraVerificationEvidence = z.infer<
  typeof CameraVerificationEvidenceSchema
>;
export type WearableVerificationEvidence = z.infer<
  typeof WearableVerificationEvidenceSchema
>;
export type VerificationEvidence = z.infer<typeof VerificationEvidenceSchema>;
export type WorkoutVerification = z.infer<typeof WorkoutVerificationSchema>;

/**
 * Backend APIs reject payloads containing these artifact kinds because they
 * can expose raw or reconstructable biometric media.
 */
export type ProhibitedMediaArtifactKind =
  | "raw_video"
  | "image_frame"
  | "uploaded_camera_file"
  | "reconstructable_biometric_media"
  | "pose_landmark_sequence";

export interface WorkoutVerificationSubmitRequest {
  verificationId: string;
  sessionId: string;
  proofMode: ProofMode;
  exerciseType: ExerciseType;
  requestedTarget: number;
  evidence: VerificationEvidence;
}

export const WorkoutVerificationSubmitRequestSchema = z
  .object({
    verificationId: z.string().uuid(),
    sessionId: z.string().uuid(),
    proofMode: z.enum(PROOF_MODES),
    exerciseType: z.enum(EXERCISE_TYPES),
    requestedTarget: z.number().int().positive(),
    evidence: VerificationEvidenceSchema,
  })
  .strict();

// ---------------------------------------------------------------------------
// Validation helper
// ---------------------------------------------------------------------------

export function validateWorkoutVerification(
  raw: unknown,
): ValidationResult<WorkoutVerification> {
  const result = WorkoutVerificationSchema.safeParse(raw);
  if (result.success) {
    return { ok: true, value: result.data };
  }
  const issues: ValidationIssue[] = result.error.issues.map((issue) => ({
    path: issue.path.join("."),
    message: issue.message,
  }));
  return { ok: false, issues };
}
