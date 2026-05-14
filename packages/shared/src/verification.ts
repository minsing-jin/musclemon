/**
 * Workout verification and evidence domain schemas for Musclemon.
 *
 * Canonical source of truth for the `workout_verification` and
 * `verification_evidence` Seed ontology concepts, shared across the
 * FastAPI backend, desktop, web, mobile, and CLI-hook clients.
 *
 * Privacy constraints encoded here (from the Seed):
 *   - Camera verification evidence NEVER contains raw video, image frames,
 *     or any media that could reconstruct a biometric recording.
 *   - Only derived counts, exercise type, thresholds, confidence score,
 *     duration, device-side verifier version, and a signed client result
 *     payload may be persisted.
 *   - `manual_confirm` alone is NEVER a valid proof_mode for acceptance;
 *     it may only be used as supplemental confirmation alongside camera or
 *     wearable evidence.
 *
 * Design notes:
 *   - Zod v3 is used for runtime validation (available in the monorepo).
 *   - TypeScript types are inferred from Zod schemas to keep them in sync.
 *   - Schema version constants let the backend reject stale payloads.
 *   - All Zod schemas are exported so Python can generate JSON Schemas via
 *     `scripts/export_schemas.py` (same pattern as session schemas).
 *
 * @module verification
 */

import { z } from "zod";

// ---------------------------------------------------------------------------
// Schema version constants
// ---------------------------------------------------------------------------

/** Increment when a breaking field change is made to WorkoutVerification. */
export const WORKOUT_VERIFICATION_SCHEMA_VERSION = "1.0.0" as const;

/** Increment when a breaking field change is made to VerificationEvidence. */
export const VERIFICATION_EVIDENCE_SCHEMA_VERSION = "1.0.0" as const;

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/**
 * The method used to prove the exercise was performed.
 *
 * Seed constraint: `manual_confirm` alone is never sufficient for acceptance.
 * It may only appear as supplemental confirmation within another proof mode's
 * evidence.
 */
export const PROOF_MODES = [
  "camera_pose",  // client-side pose estimation (no raw video uploaded)
  "wearable_sync", // external wearable device sync
  "manual_confirm", // self-certification only (supplemental, rejected if sole mode)
] as const;
export type ProofMode = (typeof PROOF_MODES)[number];

export const ProofModeSchema = z.enum(PROOF_MODES);

/**
 * Supported exercise categories.
 * Extend this list as new exercise types are added to the domain.
 */
export const EXERCISE_TYPES = ["pushup", "plank", "squat", "burpee"] as const;
export type ExerciseType = (typeof EXERCISE_TYPES)[number];

export const ExerciseTypeSchema = z.enum(EXERCISE_TYPES);

/**
 * Server-side validation status of a verification attempt.
 * Only `accepted` verifications may produce XP events.
 */
export const VERIFICATION_STATUSES = [
  "pending",   // submitted, awaiting server-side validation
  "accepted",  // server validated; XP event may be created
  "rejected",  // server rejected; rejectionReason is set
] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const VerificationStatusSchema = z.enum(VERIFICATION_STATUSES);

// ---------------------------------------------------------------------------
// Re-usable field primitives
// ---------------------------------------------------------------------------

/** UUID v4 string. Lower-cased on the wire. */
const uuidV4Schema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    "must be a lower-cased UUID v4",
  );

/** ISO 8601 UTC timestamp ending in `Z`. Length-bounded against regex DoS. */
const isoUtcSchema = z
  .string()
  .max(40)
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/,
    "must be an ISO 8601 UTC timestamp ending in Z",
  )
  .refine((v) => Number.isFinite(Date.parse(v)), "not a valid calendar date");

/** Non-negative integer. */
const nonNegIntSchema = z.number().int().nonnegative();

/** Confidence score in [0, 1]. */
const confidenceSchema = z.number().min(0).max(1);

// ---------------------------------------------------------------------------
// VerificationEvidence — discriminated union by proof_mode
// ---------------------------------------------------------------------------

/**
 * Evidence produced by client-side pose estimation.
 *
 * Privacy rules:
 *   - Raw video, image frames, or any landmark sequence that could
 *     reconstruct a recording MUST NOT be included.
 *   - Only the fields enumerated below are allowed by the Seed.
 */
export const CameraPoseEvidenceSchema = z.object({
  proofMode: z.literal("camera_pose"),
  /** Derived repetition count from pose estimation (null for duration-based exercises). */
  derivedRepCount: z.number().int().nonnegative().nullable(),
  /** Exercise category used during the estimation run. */
  exerciseType: ExerciseTypeSchema,
  /**
   * Confidence threshold (0–1) configured on the device.
   * A rep is counted only when pose confidence exceeds this value.
   */
  thresholdPct: confidenceSchema,
  /** Mean confidence score across all accepted frames in [0, 1]. */
  confidenceScore: confidenceSchema,
  /** Total duration the client ran the estimator, in milliseconds. */
  durationMs: nonNegIntSchema,
  /** Semver of the on-device verifier library (e.g. "1.2.0"). */
  deviceVerifierVersion: z.string().min(1).max(32),
  /**
   * Signed opaque payload from the device verifier.
   * The backend verifies this signature before accepting.
   * Contains: exercise_type, rep_count, duration_ms, device_id, timestamp.
   * Format: base64url-encoded JWT or compact JSON with HMAC.
   */
  signedClientResult: z.string().min(1).max(4096),
});

export type CameraPoseEvidence = z.infer<typeof CameraPoseEvidenceSchema>;

/**
 * Evidence produced by syncing with an external wearable device.
 * The backend validates the external workout against the wearable's API
 * before accepting.
 */
export const WearableSyncEvidenceSchema = z.object({
  proofMode: z.literal("wearable_sync"),
  /** Wearable platform (e.g. "apple_health", "garmin", "fitbit"). */
  provider: z.string().min(1).max(64),
  /** Workout identifier as returned by the wearable provider's API. */
  externalWorkoutId: z.string().min(1).max(256),
  /**
   * Content-based fingerprint for deduplication when the provider does not
   * issue stable IDs (e.g. "sha256:abc123..."). Null when externalWorkoutId
   * is stable enough.
   */
  externalFingerprint: z.string().max(256).nullable(),
  /** How the wearable's activity type maps to a Musclemon exercise type. */
  exerciseMapping: ExerciseTypeSchema,
  /** Duration of the workout in milliseconds, as reported by the wearable. */
  durationMs: nonNegIntSchema,
  /** Calories burned as reported by the wearable (null if not provided). */
  caloriesBurned: z.number().nonnegative().nullable(),
  /**
   * Rep count derived from the wearable's data (null if not available or
   * not applicable for the exercise type).
   */
  derivedRepCount: z.number().int().nonnegative().nullable(),
  /**
   * Stable deduplication key composed by the client.
   * Format: `<provider>:<externalWorkoutId or fingerprint>`.
   * The backend rejects duplicate keys within a user's ledger.
   */
  deduplicationKey: z.string().min(1).max(512),
});

export type WearableSyncEvidence = z.infer<typeof WearableSyncEvidenceSchema>;

/**
 * Evidence for a manual self-certification attempt.
 *
 * Seed constraint: `manual_confirm` is NEVER sufficient for acceptance on
 * its own. The backend rejects WorkoutVerification records where the only
 * evidence is ManualConfirmEvidence. It may appear as supplemental
 * confirmation in the `supplementalNotes` field of another evidence type
 * in a future version.
 */
export const ManualConfirmEvidenceSchema = z.object({
  proofMode: z.literal("manual_confirm"),
  /** User-supplied free-text note (optional). Stored for audit purposes only. */
  userNote: z.string().max(512).nullable(),
  /** ISO 8601 UTC timestamp when the user tapped "confirm". */
  confirmedAt: isoUtcSchema,
});

export type ManualConfirmEvidence = z.infer<typeof ManualConfirmEvidenceSchema>;

/**
 * Discriminated union of all valid evidence types.
 *
 * The `proofMode` field is the discriminant. Adding new evidence variants
 * requires bumping VERIFICATION_EVIDENCE_SCHEMA_VERSION.
 */
export const VerificationEvidenceSchema = z.discriminatedUnion("proofMode", [
  CameraPoseEvidenceSchema,
  WearableSyncEvidenceSchema,
  ManualConfirmEvidenceSchema,
]);

export type VerificationEvidence = z.infer<typeof VerificationEvidenceSchema>;

// ---------------------------------------------------------------------------
// WorkoutVerification — the top-level domain record
// ---------------------------------------------------------------------------

/**
 * A single workout verification attempt.
 *
 * Lifecycle:
 *   1. Client submits POST /v1/verifications with status="pending".
 *   2. Backend validates evidence (signature check, wearable API call, etc.).
 *   3. Backend updates status to "accepted" or "rejected".
 *   4. On "accepted", backend creates an XP event in the same transaction.
 *
 * Seed invariants enforced here:
 *   - `proofMode` must match `evidence.proofMode`.
 *   - `acceptedAt` and `linkedXpEventId` are null while status !== "accepted".
 *   - `rejectionReason` is null while status !== "rejected".
 *   - `manual_confirm` alone is never accepted (enforced by backend policy;
 *     the schema allows it to be submitted so the backend can return a proper
 *     rejection rather than a 400).
 */
export const WorkoutVerificationSchema = z
  .object({
    /** Schema version for forward-compatibility checks. */
    schemaVersion: z
      .literal(WORKOUT_VERIFICATION_SCHEMA_VERSION)
      .default(WORKOUT_VERIFICATION_SCHEMA_VERSION),

    /** Backend-assigned UUID for this verification attempt. */
    verificationId: uuidV4Schema,

    /** User who submitted the verification. */
    userId: z.string().min(1),

    /**
     * Coding session that triggered the exercise prompt, if any.
     * Null when the user initiates verification manually from the app.
     */
    sessionId: uuidV4Schema.nullable(),

    /**
     * The method of proof. MUST match `evidence.proofMode`.
     * Validated by the cross-field refinement below.
     */
    proofMode: ProofModeSchema,

    /** The exercise the user performed. */
    exerciseType: ExerciseTypeSchema,

    /**
     * Target the user was asked to complete.
     * For rep-based exercises: number of reps (e.g. 10).
     * For duration-based exercises: duration in seconds (e.g. 30).
     */
    requestedTarget: z.number().positive(),

    /**
     * Proof-mode-specific evidence bundle.
     * Raw camera media is explicitly prohibited (see CameraPoseEvidenceSchema).
     */
    evidence: VerificationEvidenceSchema,

    /** Server-side validation outcome. */
    status: VerificationStatusSchema,

    /**
     * Human-readable reason why the backend rejected this verification.
     * Null when status is not "rejected".
     */
    rejectionReason: z.string().max(1024).nullable(),

    /**
     * ISO 8601 UTC timestamp when the backend set status to "accepted".
     * Null while status !== "accepted".
     */
    acceptedAt: isoUtcSchema.nullable(),

    /**
     * UUID of the XP event created when this verification was accepted.
     * Null until the backend creates the XP event.
     */
    linkedXpEventId: uuidV4Schema.nullable(),

    /** ISO 8601 UTC timestamp when this record was first created. */
    createdAt: isoUtcSchema,
  })
  // Cross-field invariants
  .refine(
    (v) => v.proofMode === v.evidence.proofMode,
    {
      message: "proofMode must match evidence.proofMode",
      path: ["proofMode"],
    },
  )
  .refine(
    (v) =>
      v.status !== "accepted" ||
      (v.acceptedAt !== null && v.linkedXpEventId !== null),
    {
      message:
        "acceptedAt and linkedXpEventId must be set when status is 'accepted'",
      path: ["acceptedAt"],
    },
  )
  .refine(
    (v) => v.status === "accepted" || v.acceptedAt === null,
    {
      message: "acceptedAt must be null when status is not 'accepted'",
      path: ["acceptedAt"],
    },
  )
  .refine(
    (v) => v.status === "accepted" || v.linkedXpEventId === null,
    {
      message: "linkedXpEventId must be null when status is not 'accepted'",
      path: ["linkedXpEventId"],
    },
  )
  .refine(
    (v) => v.status !== "rejected" || v.rejectionReason !== null,
    {
      message: "rejectionReason must be set when status is 'rejected'",
      path: ["rejectionReason"],
    },
  )
  .refine(
    (v) => v.status === "rejected" || v.rejectionReason === null,
    {
      message: "rejectionReason must be null when status is not 'rejected'",
      path: ["rejectionReason"],
    },
  );

export type WorkoutVerification = z.infer<typeof WorkoutVerificationSchema>;

// ---------------------------------------------------------------------------
// API request/response payloads
// ---------------------------------------------------------------------------

/**
 * POST /v1/verifications
 * Submitted by the client to initiate a verification attempt.
 * The backend assigns verificationId, status, and timestamps.
 */
export const SubmitVerificationRequestSchema = z.object({
  /** Client-generated idempotency key (UUID v4). Safe to retry. */
  idempotencyKey: uuidV4Schema,
  sessionId: uuidV4Schema.nullable(),
  proofMode: ProofModeSchema,
  exerciseType: ExerciseTypeSchema,
  requestedTarget: z.number().positive(),
  evidence: VerificationEvidenceSchema,
  /** Schema version the client used to build this payload. */
  schemaVersion: z
    .literal(WORKOUT_VERIFICATION_SCHEMA_VERSION)
    .default(WORKOUT_VERIFICATION_SCHEMA_VERSION),
});

export type SubmitVerificationRequest = z.infer<
  typeof SubmitVerificationRequestSchema
>;

/**
 * The minimal record returned immediately after POST /v1/verifications.
 * Status is always "pending" on initial response; clients poll or subscribe
 * to receive the final accepted/rejected state.
 */
export const VerificationAckSchema = z.object({
  verificationId: uuidV4Schema,
  status: z.literal("pending"),
  createdAt: isoUtcSchema,
});

export type VerificationAck = z.infer<typeof VerificationAckSchema>;

// ---------------------------------------------------------------------------
// Prohibited media artifacts (documented rejection type)
// ---------------------------------------------------------------------------

/**
 * Categories of media that MUST NOT be included in any verification payload.
 * The backend rejects any request containing these; this type documents the
 * policy for client-side enforcement as well.
 *
 * Corresponds to the Seed `prohibited_media_artifact` concept.
 */
export const PROHIBITED_MEDIA_ARTIFACT_CATEGORIES = [
  "raw_video",           // any video file or video blob
  "image_frame",         // any individual image frame
  "uploaded_camera_file", // camera capture uploaded as a file
  "landmark_sequence",   // pose landmark arrays that could reconstruct motion
  "biometric_media",     // any other biometric recording
] as const;

export type ProhibitedMediaArtifactCategory =
  (typeof PROHIBITED_MEDIA_ARTIFACT_CATEGORIES)[number];

// ---------------------------------------------------------------------------
// Verification policy constants (mirrors backend VerificationPolicy)
// ---------------------------------------------------------------------------

/**
 * Policy metadata for each proof mode.
 * Used by the backend validator and surfaced to clients for UX hints.
 */
export interface VerificationPolicyEntry {
  proofMode: ProofMode;
  /** Whether this proof mode can be the sole basis for acceptance. */
  canBeAcceptedAlone: boolean;
  /** Minimum confidence score the backend requires before accepting. */
  minConfidenceScore: number | null;
  /** Human-readable description of required evidence fields. */
  requiredEvidenceSummary: string;
}

export const VERIFICATION_POLICIES: Record<ProofMode, VerificationPolicyEntry> =
  {
    camera_pose: {
      proofMode: "camera_pose",
      canBeAcceptedAlone: true,
      minConfidenceScore: 0.7,
      requiredEvidenceSummary:
        "derivedRepCount or durationMs, confidenceScore >= 0.7, deviceVerifierVersion, signedClientResult",
    },
    wearable_sync: {
      proofMode: "wearable_sync",
      canBeAcceptedAlone: true,
      minConfidenceScore: null,
      requiredEvidenceSummary:
        "externalWorkoutId or externalFingerprint, deduplicationKey, provider, exerciseMapping, durationMs",
    },
    manual_confirm: {
      proofMode: "manual_confirm",
      canBeAcceptedAlone: false, // Seed constraint: never accepted alone
      minConfidenceScore: null,
      requiredEvidenceSummary:
        "confirmedAt — SUPPLEMENTAL ONLY; always rejected when used as sole proof mode",
    },
  };

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

export type VerificationValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; issues: Array<{ path: string; message: string }> };

/**
 * Parse and validate a raw unknown value as a WorkoutVerification.
 * Returns a typed result union rather than throwing.
 */
export function parseWorkoutVerification(
  raw: unknown,
): VerificationValidationResult<WorkoutVerification> {
  const result = WorkoutVerificationSchema.safeParse(raw);
  if (result.success) {
    return { ok: true, value: result.data };
  }
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })),
  };
}

/**
 * Parse and validate a raw unknown value as a SubmitVerificationRequest.
 * Returns a typed result union rather than throwing.
 */
export function parseSubmitVerificationRequest(
  raw: unknown,
): VerificationValidationResult<SubmitVerificationRequest> {
  const result = SubmitVerificationRequestSchema.safeParse(raw);
  if (result.success) {
    return { ok: true, value: result.data };
  }
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })),
  };
}
