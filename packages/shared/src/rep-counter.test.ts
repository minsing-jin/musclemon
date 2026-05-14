/**
 * Tests for the rep-counting state machine. Same conventions as the rest of
 * packages/shared/src: vitest, no ambient time, deterministic inputs.
 *
 * The keypoint helpers below produce exactly the angles the algorithm cares
 * about, so tests stay focused on transitions instead of pixel arithmetic.
 */

import { describe, it, expect } from "vitest";

import {
  KEYPOINT_NAMES,
  PLANK_REP_HOLD_MS,
  PUSHUP_DOWN_DEG,
  PUSHUP_UP_DEG,
  SQUAT_DOWN_DEG,
  SQUAT_UP_DEG,
  initRepCounter,
  ingestPose,
  triAngle,
  type Keypoint,
  type KeypointName,
  type Pose,
  type RepCounterState,
} from "./rep-counter";

const T0 = 1_700_000_000_000;

const HIGH_SCORE = 0.9;

function kp(name: KeypointName, x: number, y: number, score = HIGH_SCORE): Keypoint {
  return { name, x, y, score };
}

/** Build a 17-keypoint pose with optional overrides per joint. */
function makePose(
  tsMs: number,
  overrides: Partial<Record<KeypointName, Keypoint>>,
): Pose {
  const keypoints: Keypoint[] = KEYPOINT_NAMES.map((name) => {
    const override = overrides[name];
    if (override) return override;
    // Default everyone off-screen with low score so they don't accidentally
    // satisfy a measurement.
    return { name, x: -1, y: -1, score: 0 };
  });
  return { tsMs, keypoints };
}

/**
 * Build a pushup pose where left elbow is at exactly `elbowDeg`.
 *
 * Layout: shoulder at origin, elbow straight below by 1 unit, wrist swung
 * around the elbow at the requested interior angle.
 */
function pushupPose(tsMs: number, elbowDeg: number): Pose {
  const shoulder = kp("left_shoulder", 0, 0);
  const elbow = kp("left_elbow", 0, 1);
  // Place wrist so that ∠(shoulder,elbow,wrist) === elbowDeg.
  // Shoulder vector from elbow points in direction (0,-1). Rotate that by
  // elbowDeg to get the wrist direction.
  const rad = (elbowDeg * Math.PI) / 180;
  const wristX = Math.sin(rad);
  const wristY = -Math.cos(rad) + 1; // +elbow.y
  const wrist = kp("left_wrist", wristX, wristY);
  return makePose(tsMs, {
    left_shoulder: shoulder,
    left_elbow: elbow,
    left_wrist: wrist,
  });
}

/** Squat pose with left knee interior angle = `kneeDeg`. */
function squatPose(tsMs: number, kneeDeg: number): Pose {
  const hip = kp("left_hip", 0, 0);
  const knee = kp("left_knee", 0, 1);
  const rad = (kneeDeg * Math.PI) / 180;
  const ankleX = Math.sin(rad);
  const ankleY = -Math.cos(rad) + 1;
  const ankle = kp("left_ankle", ankleX, ankleY);
  return makePose(tsMs, {
    left_hip: hip,
    left_knee: knee,
    left_ankle: ankle,
  });
}

/** Plank pose: body angle (shoulder→hip→ankle) at `lineDeg`. */
function plankPose(tsMs: number, lineDeg: number): Pose {
  const hip = kp("left_hip", 0, 0);
  const shoulder = kp("left_shoulder", -1, 0);
  // Place ankle so the interior angle ∠(shoulder,hip,ankle) equals lineDeg.
  // shoulder direction from hip is (-1, 0). Rotate by lineDeg.
  const rad = (lineDeg * Math.PI) / 180;
  // 2D rotation matrix applied to (-1, 0):
  //   x' = -cos(rad), y' = -sin(rad). But we want sweep below the body, so
  //   negate y.
  const ankleX = -Math.cos(rad);
  const ankleY = Math.sin(rad);
  const ankle = kp("left_ankle", ankleX, ankleY);
  return makePose(tsMs, {
    left_shoulder: shoulder,
    left_hip: hip,
    left_ankle: ankle,
  });
}

/** Burpee torso pose with shoulder→hip vector at `torsoDeg` from horizontal. */
function burpeePose(tsMs: number, torsoDeg: number): Pose {
  // Hip at origin, shoulder above-and-to-the-side at angle torsoDeg.
  const rad = (torsoDeg * Math.PI) / 180;
  const hip = kp("left_hip", 0, 0);
  const shoulder = kp("left_shoulder", Math.cos(rad), -Math.sin(rad));
  return makePose(tsMs, {
    left_hip: hip,
    left_shoulder: shoulder,
  });
}

function feed(state: RepCounterState, poses: ReadonlyArray<Pose>): RepCounterState {
  let s = state;
  for (const p of poses) {
    s = ingestPose(s, p).state;
  }
  return s;
}

describe("triAngle", () => {
  it("returns 90° for orthogonal vectors", () => {
    const a: Keypoint = { name: "nose", x: 0, y: 1, score: 1 };
    const b: Keypoint = { name: "nose", x: 0, y: 0, score: 1 };
    const c: Keypoint = { name: "nose", x: 1, y: 0, score: 1 };
    expect(triAngle(a, b, c)).toBeCloseTo(90, 5);
  });

  it("returns null when any input is null", () => {
    const a: Keypoint = { name: "nose", x: 0, y: 1, score: 1 };
    expect(triAngle(a, null, a)).toBeNull();
  });
});

describe("pushup rep counting", () => {
  it("starts with zero reps and unknown phase", () => {
    const s = initRepCounter("pushup");
    expect(s.reps).toBe(0);
    expect(s.phase).toBe("unknown");
  });

  it("counts a rep on a full down→up cycle", () => {
    const s0 = initRepCounter("pushup");
    // Start fully extended, then go down, then come back up.
    const r1 = ingestPose(s0, pushupPose(T0, 170));
    expect(r1.state.phase).toBe("up");
    expect(r1.events).toHaveLength(0);

    const r2 = ingestPose(r1.state, pushupPose(T0 + 200, PUSHUP_DOWN_DEG - 5));
    expect(r2.state.phase).toBe("down");
    expect(r2.events).toHaveLength(0);

    const r3 = ingestPose(r2.state, pushupPose(T0 + 600, PUSHUP_UP_DEG + 5));
    expect(r3.state.phase).toBe("up");
    expect(r3.state.reps).toBe(1);
    expect(r3.events).toEqual([{ exercise: "pushup", index: 1, tsMs: T0 + 600 }]);
  });

  it("does not double-count micro-jitter inside the down phase", () => {
    const s = feed(initRepCounter("pushup"), [
      pushupPose(T0, 170),
      pushupPose(T0 + 100, 80),
      pushupPose(T0 + 150, 95), // jitter back above down threshold but below up threshold
      pushupPose(T0 + 200, 80),
      pushupPose(T0 + 400, 160),
    ]);
    expect(s.reps).toBe(1);
    expect(s.phase).toBe("up");
  });

  it("counts ten consecutive reps", () => {
    let s = initRepCounter("pushup");
    let t = T0;
    s = ingestPose(s, pushupPose(t, 170)).state;
    for (let i = 0; i < 10; i++) {
      t += 200;
      s = ingestPose(s, pushupPose(t, 60)).state;
      t += 200;
      s = ingestPose(s, pushupPose(t, 170)).state;
    }
    expect(s.reps).toBe(10);
  });

  it("drops frames when keypoints are missing/low confidence", () => {
    const s0 = initRepCounter("pushup");
    const blank = makePose(T0, {});
    const r = ingestPose(s0, blank);
    expect(r.state.reps).toBe(0);
    expect(r.state.droppedFrames).toBe(1);
    expect(r.state.phase).toBe("unknown");
  });
});

describe("squat rep counting", () => {
  it("counts a rep on stand→deep→stand", () => {
    let s = initRepCounter("squat");
    s = ingestPose(s, squatPose(T0, SQUAT_UP_DEG + 5)).state;
    s = ingestPose(s, squatPose(T0 + 300, SQUAT_DOWN_DEG - 10)).state;
    s = ingestPose(s, squatPose(T0 + 600, SQUAT_UP_DEG + 5)).state;
    expect(s.reps).toBe(1);
    expect(s.phase).toBe("up");
  });

  it("requires reaching the down threshold", () => {
    // Bobbing slightly never crosses SQUAT_DOWN_DEG → no reps.
    let s = initRepCounter("squat");
    s = ingestPose(s, squatPose(T0, 170)).state;
    s = ingestPose(s, squatPose(T0 + 200, 130)).state; // not deep enough
    s = ingestPose(s, squatPose(T0 + 400, 170)).state;
    expect(s.reps).toBe(0);
  });
});

describe("plank time accumulation", () => {
  it("does not count time on the very first frame", () => {
    const s0 = initRepCounter("plank");
    const r = ingestPose(s0, plankPose(T0, 180));
    expect(r.state.heldMs).toBe(0);
    expect(r.state.lastTsMs).toBe(T0);
  });

  it("accumulates time only while in form", () => {
    let s = initRepCounter("plank");
    s = ingestPose(s, plankPose(T0, 180)).state;
    // 1s in form
    s = ingestPose(s, plankPose(T0 + 1000, 180)).state;
    expect(s.heldMs).toBe(1000);
    // 0.5s out of form (sagging) — should NOT add to heldMs
    s = ingestPose(s, plankPose(T0 + 1500, 140)).state;
    expect(s.heldMs).toBe(1000);
    // 1s back in form
    s = ingestPose(s, plankPose(T0 + 2500, 175)).state;
    expect(s.heldMs).toBe(2000);
  });

  it("emits a rep event each PLANK_REP_HOLD_MS held", () => {
    let s = initRepCounter("plank");
    let allEvents: ReturnType<typeof ingestPose>["events"] = [];
    s = ingestPose(s, plankPose(T0, 180)).state;
    // Hold continuously for slightly more than 2 * PLANK_REP_HOLD_MS.
    const total = PLANK_REP_HOLD_MS * 2 + 100;
    const step = 500;
    let t = T0;
    for (let elapsed = step; elapsed <= total; elapsed += step) {
      t = T0 + elapsed;
      const r = ingestPose(s, plankPose(t, 180));
      s = r.state;
      allEvents = [...allEvents, ...r.events];
    }
    expect(s.reps).toBe(2);
    expect(allEvents).toHaveLength(2);
    expect(allEvents[0]?.exercise).toBe("plank");
    expect(allEvents[0]?.index).toBe(1);
    expect(allEvents[1]?.index).toBe(2);
  });

  it("rejects unrealistically large frame gaps", () => {
    let s = initRepCounter("plank");
    s = ingestPose(s, plankPose(T0, 180)).state;
    // 30s gap — likely a backgrounded tab. Should not credit 30s of held time.
    s = ingestPose(s, plankPose(T0 + 30_000, 180)).state;
    expect(s.heldMs).toBe(0);
  });
});

describe("burpee rep counting", () => {
  it("counts a rep on stand → flat → stand", () => {
    let s = initRepCounter("burpee");
    s = ingestPose(s, burpeePose(T0, 80)).state; // standing
    s = ingestPose(s, burpeePose(T0 + 500, 10)).state; // flat
    s = ingestPose(s, burpeePose(T0 + 1000, 85)).state; // standing
    expect(s.reps).toBe(1);
    expect(s.phase).toBe("up");
  });
});

describe("frame-time invariants", () => {
  it("ignores frames with timestamps before lastTsMs", () => {
    let s = initRepCounter("pushup");
    s = ingestPose(s, pushupPose(T0 + 1000, 170)).state;
    const before = s;
    const r = ingestPose(s, pushupPose(T0, 60));
    expect(r.state).toEqual(before);
    expect(r.events).toHaveLength(0);
  });
});
