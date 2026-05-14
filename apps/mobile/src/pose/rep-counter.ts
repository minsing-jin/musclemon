/**
 * Local copy of `packages/shared/src/rep-counter.ts`. The shared package has
 * no npm entrypoint yet (same situation `packages/cli-hooks/src/wire.ts`
 * calls out), and Metro doesn't resolve out of the Expo project root, so
 * mobile keeps its own copy.
 *
 * Keep this file in sync with packages/shared/src/rep-counter.ts. The unit
 * tests live in the shared workspace.
 */

export type ExerciseType = "pushup" | "plank" | "squat" | "burpee";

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
  readonly x: number;
  readonly y: number;
  readonly score: number;
  readonly name: KeypointName;
}

export interface Pose {
  readonly keypoints: ReadonlyArray<Keypoint>;
  readonly tsMs: number;
}

export type Phase = "unknown" | "up" | "down";

export interface RepCounterState {
  readonly exercise: ExerciseType;
  readonly reps: number;
  readonly phase: Phase;
  readonly lastTsMs: number | null;
  readonly heldMs: number;
  readonly droppedFrames: number;
}

export interface RepEvent {
  readonly exercise: ExerciseType;
  readonly index: number;
  readonly tsMs: number;
}

export interface IngestResult {
  readonly state: RepCounterState;
  readonly events: ReadonlyArray<RepEvent>;
}

export const MIN_SCORE = 0.3;
export const PUSHUP_DOWN_DEG = 90;
export const PUSHUP_UP_DEG = 150;
export const SQUAT_DOWN_DEG = 100;
export const SQUAT_UP_DEG = 160;
export const BURPEE_DOWN_DEG = 30;
export const BURPEE_UP_DEG = 75;
export const PLANK_LINE_MIN_DEG = 160;
export const PLANK_LINE_MAX_DEG = 200;
export const PLANK_REP_HOLD_MS = 5_000;
export const MAX_FRAME_DELTA_MS = 1_500;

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

export function ingestPose(state: RepCounterState, pose: Pose): IngestResult {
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
      const _never: never = state.exercise;
      void _never;
      return { state, events: [] };
    }
  }
}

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
    state: { ...state, reps, phase, lastTsMs: pose.tsMs },
    events,
  };
}

function measureAngle(
  kind: "pushup" | "squat" | "burpee",
  k: KeypointMap,
): number | null {
  switch (kind) {
    case "pushup":
      return betterOf(
        triAngle(k.left_shoulder, k.left_elbow, k.left_wrist),
        triAngle(k.right_shoulder, k.right_elbow, k.right_wrist),
      );
    case "squat":
      return betterOf(
        triAngle(k.left_hip, k.left_knee, k.left_ankle),
        triAngle(k.right_hip, k.right_knee, k.right_ankle),
      );
    case "burpee": {
      const shoulder = pickBetter(k.left_shoulder, k.right_shoulder);
      const hip = pickBetter(k.left_hip, k.right_hip);
      if (shoulder === null || hip === null) return null;
      const dx = shoulder.x - hip.x;
      const dy = hip.y - shoulder.y;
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
  const phase: Phase = inForm ? "down" : "up";
  let heldMs = state.heldMs;
  if (inForm && state.lastTsMs !== null) {
    const delta = pose.tsMs - state.lastTsMs;
    if (delta > 0 && delta <= MAX_FRAME_DELTA_MS) heldMs += delta;
  }
  let reps = state.reps;
  const events: RepEvent[] = [];
  while (heldMs >= (reps + 1) * PLANK_REP_HOLD_MS) {
    reps += 1;
    events.push({ exercise: "plank", index: reps, tsMs: pose.tsMs });
  }
  return {
    state: { ...state, reps, phase, lastTsMs: pose.tsMs, heldMs },
    events,
  };
}

type KeypointMap = Readonly<Record<KeypointName, Keypoint | null>>;

function indexKeypoints(points: ReadonlyArray<Keypoint>): KeypointMap {
  const out: Record<KeypointName, Keypoint | null> = {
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
    if (p.score >= MIN_SCORE) out[p.name] = p;
  }
  return out;
}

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
