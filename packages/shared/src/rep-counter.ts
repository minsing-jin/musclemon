/**
 * Rep-counting state machine driven by pose keypoints.
 *
 * Pose-detection models (MoveNet/BlazePose/MediaPipe) emit 17 COCO-style
 * keypoints per frame. This module turns a stream of those frames into rep
 * events without doing any inference itself — pure, deterministic, testable.
 *
 * The four supported exercises map to Musclemon's stat axes:
 *   pushup → ATK, plank → DEF, squat → HP, burpee → SPD.
 *
 * Each rep is detected via a hysteresis state machine over a joint angle:
 *   - "down" phase enters when the angle drops below the down threshold,
 *   - "up" phase enters when it rises above the up threshold,
 *   - one rep is counted on the down→up transition.
 *
 * Plank is the exception: it tracks accumulated *time held* in correct form
 * rather than a count, and emits a "rep" every `PLANK_REP_HOLD_MS` of held
 * time. This keeps the downstream XP grant logic uniform across exercises.
 *
 * Privacy: this module never sees raw camera frames — only the numeric
 * keypoints that the on-device detector produced.
 */

export type ExerciseType = "pushup" | "plank" | "squat" | "burpee";

/** COCO-17 keypoint names emitted by MoveNet / BlazePose / MediaPipe. */
export const KEYPOINT_NAMES = [
  "nose",
  "left_eye",
  "right_eye",
  "left_ear",
  "right_ear",
  "left_shoulder",
  "right_shoulder",
  "left_elbow",
  "right_elbow",
  "left_wrist",
  "right_wrist",
  "left_hip",
  "right_hip",
  "left_knee",
  "right_knee",
  "left_ankle",
  "right_ankle",
] as const;

export type KeypointName = (typeof KEYPOINT_NAMES)[number];

export interface Keypoint {
  /** Pixel-space x coordinate. Origin is top-left of the camera frame. */
  readonly x: number;
  /** Pixel-space y coordinate. Origin is top-left of the camera frame. */
  readonly y: number;
  /** Detection confidence in [0, 1]. */
  readonly score: number;
  readonly name: KeypointName;
}

export interface Pose {
  readonly keypoints: ReadonlyArray<Keypoint>;
  /** Timestamp the frame was sampled at, in epoch milliseconds. */
  readonly tsMs: number;
}

/**
 * Internal phase for a hysteresis-counted exercise.
 *
 *   "unknown" — we haven't seen a confident reading yet.
 *   "up"      — limbs extended (top of pushup, standing on squat).
 *   "down"    — limbs flexed (bottom of pushup, deep squat).
 */
export type Phase = "unknown" | "up" | "down";

export interface RepCounterState {
  readonly exercise: ExerciseType;
  readonly reps: number;
  readonly phase: Phase;
  /** Last frame timestamp we accepted, ms. `null` until first valid frame. */
  readonly lastTsMs: number | null;
  /**
   * Plank-only: total time the plank has been held in correct form, ms.
   * For pushup/squat/burpee this stays at 0.
   */
  readonly heldMs: number;
  /** Frames dropped because too many keypoints were below `MIN_SCORE`. */
  readonly droppedFrames: number;
}

export interface RepEvent {
  readonly exercise: ExerciseType;
  readonly index: number; // 1-indexed: the n-th rep.
  readonly tsMs: number;
}

export interface IngestResult {
  readonly state: RepCounterState;
  readonly events: ReadonlyArray<RepEvent>;
}

// ---------------------------------------------------------------------------
// Tunables. Picked from the standard MoveNet rep-counting heuristics; the
// values are exposed so tests and downstream UI can introspect them.
// ---------------------------------------------------------------------------

/** Minimum keypoint score to trust a joint. Below this we drop the frame. */
export const MIN_SCORE = 0.3;

/** Pushup elbow-angle thresholds (degrees). Hysteresis avoids jitter reps. */
export const PUSHUP_DOWN_DEG = 90;
export const PUSHUP_UP_DEG = 150;

/** Squat knee-angle thresholds (degrees). */
export const SQUAT_DOWN_DEG = 100;
export const SQUAT_UP_DEG = 160;

/** Burpee — torso-vertical angle. <30° = lying flat, >75° = standing tall. */
export const BURPEE_DOWN_DEG = 30;
export const BURPEE_UP_DEG = 75;

/** Plank — body line angle (shoulder→hip→ankle) must stay within this band. */
export const PLANK_LINE_MIN_DEG = 160;
export const PLANK_LINE_MAX_DEG = 200;

/** One plank "rep" credited per this many milliseconds of held form. */
export const PLANK_REP_HOLD_MS = 5_000;

/** Reject frame deltas larger than this (clock skew / paused tab). */
export const MAX_FRAME_DELTA_MS = 1_500;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function initRepCounter(exercise: ExerciseType): RepCounterState {
  return {
    exercise,
    reps: 0,
    phase: "unknown",
    lastTsMs: null,
    heldMs: 0,
    droppedFrames: 0,
  };
}

/**
 * Feed a single detected pose into the state machine.
 *
 * Returns the new state plus any rep events produced by this frame (usually
 * 0 or 1, but plank can fire >1 if the held time crosses multiple thresholds
 * because of a long frame gap).
 *
 * The function is pure: it does not mutate `state`, it does not call into
 * any system clock. The caller controls time via `pose.tsMs`.
 */
export function ingestPose(
  state: RepCounterState,
  pose: Pose,
): IngestResult {
  // Reject backwards-in-time frames outright; a monotonic clock is required
  // for plank time accumulation to make sense.
  if (state.lastTsMs !== null && pose.tsMs < state.lastTsMs) {
    return { state, events: [] };
  }

  const lookup = indexKeypoints(pose.keypoints);

  switch (state.exercise) {
    case "pushup":
      return ingestAngleExercise(state, pose, lookup, {
        kind: "pushup",
        downThreshold: PUSHUP_DOWN_DEG,
        upThreshold: PUSHUP_UP_DEG,
      });
    case "squat":
      return ingestAngleExercise(state, pose, lookup, {
        kind: "squat",
        downThreshold: SQUAT_DOWN_DEG,
        upThreshold: SQUAT_UP_DEG,
      });
    case "burpee":
      return ingestAngleExercise(state, pose, lookup, {
        kind: "burpee",
        downThreshold: BURPEE_DOWN_DEG,
        upThreshold: BURPEE_UP_DEG,
      });
    case "plank":
      return ingestPlank(state, pose, lookup);
    default: {
      // Exhaustiveness guard.
      const _never: never = state.exercise;
      void _never;
      return { state, events: [] };
    }
  }
}

// ---------------------------------------------------------------------------
// Angle-driven exercises (pushup / squat / burpee)
// ---------------------------------------------------------------------------

interface AngleConfig {
  readonly kind: "pushup" | "squat" | "burpee";
  readonly downThreshold: number;
  readonly upThreshold: number;
}

function ingestAngleExercise(
  state: RepCounterState,
  pose: Pose,
  lookup: KeypointMap,
  cfg: AngleConfig,
): IngestResult {
  const angle = measureAngle(cfg.kind, lookup);
  if (angle === null) {
    return {
      state: { ...state, droppedFrames: state.droppedFrames + 1 },
      events: [],
    };
  }

  let phase: Phase = state.phase;
  let reps = state.reps;
  const events: RepEvent[] = [];

  if (phase === "unknown") {
    // Establish the starting phase. Anything in the "up" band locks us into
    // up; deep flexion locks us into down. Mid-range stays unknown.
    if (angle >= cfg.upThreshold) phase = "up";
    else if (angle <= cfg.downThreshold) phase = "down";
  } else if (phase === "up" && angle <= cfg.downThreshold) {
    phase = "down";
  } else if (phase === "down" && angle >= cfg.upThreshold) {
    phase = "up";
    reps += 1;
    events.push({ exercise: cfg.kind, index: reps, tsMs: pose.tsMs });
  }

  return {
    state: {
      ...state,
      reps,
      phase,
      lastTsMs: pose.tsMs,
    },
    events,
  };
}

function measureAngle(
  kind: "pushup" | "squat" | "burpee",
  k: KeypointMap,
): number | null {
  switch (kind) {
    case "pushup":
      // Elbow angle (shoulder→elbow→wrist). Use the better-scoring side, or
      // the average if both sides are visible.
      return betterOf(
        triAngle(k.left_shoulder, k.left_elbow, k.left_wrist),
        triAngle(k.right_shoulder, k.right_elbow, k.right_wrist),
      );
    case "squat":
      // Knee angle (hip→knee→ankle).
      return betterOf(
        triAngle(k.left_hip, k.left_knee, k.left_ankle),
        triAngle(k.right_hip, k.right_knee, k.right_ankle),
      );
    case "burpee": {
      // Torso angle relative to vertical: 0° lying flat, 90° standing tall.
      // Reuse the better side's shoulder + hip; missing keypoints → null.
      const shoulder = pickBetter(k.left_shoulder, k.right_shoulder);
      const hip = pickBetter(k.left_hip, k.right_hip);
      if (shoulder === null || hip === null) return null;
      const dx = shoulder.x - hip.x;
      const dy = hip.y - shoulder.y; // image y grows downward.
      const radians = Math.atan2(Math.abs(dy), Math.abs(dx));
      return (radians * 180) / Math.PI;
    }
    default: {
      const _never: never = kind;
      void _never;
      return null;
    }
  }
}

// ---------------------------------------------------------------------------
// Plank
// ---------------------------------------------------------------------------

function ingestPlank(
  state: RepCounterState,
  pose: Pose,
  k: KeypointMap,
): IngestResult {
  const line = betterOf(
    triAngle(k.left_shoulder, k.left_hip, k.left_ankle),
    triAngle(k.right_shoulder, k.right_hip, k.right_ankle),
  );
  if (line === null) {
    return {
      state: { ...state, droppedFrames: state.droppedFrames + 1 },
      events: [],
    };
  }

  const inForm = line >= PLANK_LINE_MIN_DEG && line <= PLANK_LINE_MAX_DEG;
  const phase: Phase = inForm ? "down" : "up"; // "down" reused for "holding".

  // Time accumulation only when in form AND we have a previous frame.
  let heldMs = state.heldMs;
  if (inForm && state.lastTsMs !== null) {
    const delta = pose.tsMs - state.lastTsMs;
    if (delta > 0 && delta <= MAX_FRAME_DELTA_MS) {
      heldMs += delta;
    }
  }

  let reps = state.reps;
  const events: RepEvent[] = [];
  while (heldMs >= (reps + 1) * PLANK_REP_HOLD_MS) {
    reps += 1;
    events.push({ exercise: "plank", index: reps, tsMs: pose.tsMs });
  }

  return {
    state: {
      ...state,
      reps,
      phase,
      lastTsMs: pose.tsMs,
      heldMs,
    },
    events,
  };
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

type KeypointMap = Readonly<Record<KeypointName, Keypoint | null>>;

function indexKeypoints(points: ReadonlyArray<Keypoint>): KeypointMap {
  const empty: Record<KeypointName, Keypoint | null> = {
    nose: null,
    left_eye: null,
    right_eye: null,
    left_ear: null,
    right_ear: null,
    left_shoulder: null,
    right_shoulder: null,
    left_elbow: null,
    right_elbow: null,
    left_wrist: null,
    right_wrist: null,
    left_hip: null,
    right_hip: null,
    left_knee: null,
    right_knee: null,
    left_ankle: null,
    right_ankle: null,
  };
  for (const p of points) {
    if (p.score >= MIN_SCORE) empty[p.name] = p;
  }
  return empty;
}

/**
 * Interior angle ABC at vertex B in degrees, or null if any keypoint is
 * missing / below confidence. Range: [0, 180].
 */
export function triAngle(
  a: Keypoint | null,
  b: Keypoint | null,
  c: Keypoint | null,
): number | null {
  if (a === null || b === null || c === null) return null;
  const v1x = a.x - b.x;
  const v1y = a.y - b.y;
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const dot = v1x * v2x + v1y * v2y;
  const m1 = Math.hypot(v1x, v1y);
  const m2 = Math.hypot(v2x, v2y);
  if (m1 === 0 || m2 === 0) return null;
  // Clamp to [-1, 1] before acos to avoid NaN from float drift.
  const cos = Math.max(-1, Math.min(1, dot / (m1 * m2)));
  return (Math.acos(cos) * 180) / Math.PI;
}

function betterOf(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return (a + b) / 2;
}

function pickBetter(
  a: Keypoint | null,
  b: Keypoint | null,
): Keypoint | null {
  if (a === null) return b;
  if (b === null) return a;
  return a.score >= b.score ? a : b;
}
