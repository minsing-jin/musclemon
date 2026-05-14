/**
 * Verified workout session — wire-form for the session history list.
 *
 * A "verified workout session" is the record produced after a user completes
 * a prompted exercise and the proof clears one of the Seed-mandated paths:
 *   * timer + manual check
 *   * client-side camera pose estimation (MediaPipe / MoveNet)
 *   * wearable sync (HealthKit / Google Fit)
 *
 * The button-only self-certification path is *not* a valid verification
 * method per the Seed, so it is absent from the enum below.
 *
 * Why this lives in `apps/web/src` (not `packages/shared`):
 *   The canonical cross-language workout schema will land alongside the
 *   FastAPI backend in a later sub-AC. The dashboard sub-AC only needs a
 *   view-side shape to render the list. Once the shared schema exists, this
 *   file becomes a thin re-export of the shared type — keeping the list
 *   render code unchanged. This mirrors the pattern set by `pet.ts`.
 *
 * Seed mapping (from `MusclemonDomain` ontology):
 *   * `workout_verification`         → VerifiedWorkoutSession.verification
 *   * `exercise_type`                → VerifiedWorkoutSession.exerciseType
 *                                       (pushup → ATK, plank → DEF,
 *                                        squat  → HP,  burpee → SPD)
 *   * `xp_event` (workout-derived)   → VerifiedWorkoutSession.xpAwarded
 */

/** Exercise categories enumerated by the Seed (closed set). */
export const EXERCISE_TYPES = ["pushup", "plank", "squat", "burpee"] as const;
export type ExerciseType = (typeof EXERCISE_TYPES)[number];

/** Verification methods. Button-only self-cert is intentionally absent
 *  per the Seed constraint that it is not allowed as a proof of work. */
export const VERIFICATION_METHODS = [
  "timer",
  "camera_pose",
  "wearable",
] as const;
export type VerificationMethod = (typeof VERIFICATION_METHODS)[number];

/** Wire-form record for one verified workout, as returned by
 *  `GET /v1/workout-sessions`. */
export interface VerifiedWorkoutSession {
  /** uuid v4 (lowercase canonical), server-assigned. */
  id: string;
  /** Which exercise was performed. */
  exerciseType: ExerciseType;
  /** Reps completed. For plank this is conventionally `0` (timer-based). */
  reps: number;
  /** Wall-clock duration of the workout, in milliseconds. */
  durationMs: number;
  /** How the workout was verified. */
  verification: VerificationMethod;
  /** XP granted by the backend xp_event for this workout. */
  xpAwarded: number;
  /** ISO 8601 UTC timestamp ending in `Z`. */
  completedAt: string;
}

/** Cheap shape check for a record off the wire. We are intentionally
 *  permissive on extra fields (the API may grow before the dashboard does)
 *  but we drop anything malformed so the list never renders garbage rows. */
export function isVerifiedWorkoutSession(
  raw: unknown,
): raw is VerifiedWorkoutSession {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || r.id.length === 0) return false;
  if (
    typeof r.exerciseType !== "string" ||
    !(EXERCISE_TYPES as readonly string[]).includes(r.exerciseType)
  ) {
    return false;
  }
  if (
    typeof r.verification !== "string" ||
    !(VERIFICATION_METHODS as readonly string[]).includes(r.verification)
  ) {
    return false;
  }
  if (
    typeof r.reps !== "number" ||
    !Number.isFinite(r.reps) ||
    !Number.isInteger(r.reps) ||
    r.reps < 0
  ) {
    return false;
  }
  if (
    typeof r.durationMs !== "number" ||
    !Number.isFinite(r.durationMs) ||
    r.durationMs < 0
  ) {
    return false;
  }
  if (
    typeof r.xpAwarded !== "number" ||
    !Number.isFinite(r.xpAwarded) ||
    r.xpAwarded < 0
  ) {
    return false;
  }
  if (typeof r.completedAt !== "string" || r.completedAt.length === 0) {
    return false;
  }
  // Cheap calendar sanity — `Date.parse` returns NaN on truly bogus strings.
  if (!Number.isFinite(Date.parse(r.completedAt))) return false;
  return true;
}

/** Format a duration in ms as a short human label, e.g. "1m 12s" or "45s".
 *  Used by the list row metadata. */
export function formatDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
}

/** Human label for an exercise type, suitable for list rows. */
export function exerciseLabel(type: ExerciseType): string {
  switch (type) {
    case "pushup":
      return "Pushups";
    case "plank":
      return "Plank";
    case "squat":
      return "Squats";
    case "burpee":
      return "Burpees";
  }
}

/** Glyph used in list rows. Pixel-flavor placeholders until the Tier 1
 *  asset bundle lands. Matches the visual language of `speciesGlyph`. */
export function exerciseGlyph(type: ExerciseType): string {
  switch (type) {
    case "pushup":
      return "💪";
    case "plank":
      return "🛡️";
    case "squat":
      return "🦵";
    case "burpee":
      return "⚡";
  }
}

/** Human label for a verification method, suitable for list rows. */
export function verificationLabel(method: VerificationMethod): string {
  switch (method) {
    case "timer":
      return "Timer";
    case "camera_pose":
      return "Camera";
    case "wearable":
      return "Wearable";
  }
}

/** Format an ISO 8601 UTC timestamp as a locale-aware short string for the
 *  list row. Falls back to the raw string if `Date.parse` rejects it. */
export function formatCompletedAt(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  // Locale-aware formatter; using `undefined` lets the browser pick the
  // user's locale. The `dateStyle: "medium"` + `timeStyle: "short"` combo
  // yields something like "May 6, 2026, 6:48 PM".
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}
