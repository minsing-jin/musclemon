import { describe, expect, it } from "vitest";

import {
  buildCameraWorkoutPayload,
  isCameraPoseVerified,
  type PoseRepSummary,
} from "./camera-pose-verification";

const SUMMARY: PoseRepSummary = {
  exercise: "pushup",
  reps: 10,
  startedAtMs: 1_700_000_000_000,
  completedAtMs: 1_700_000_030_000,
  detector: "movenet",
};

describe("camera pose verification", () => {
  it("accepts 10 pushups within the plus/minus 2 rep tolerance", () => {
    expect(isCameraPoseVerified({ ...SUMMARY, reps: 8 })).toBe(true);
    expect(isCameraPoseVerified({ ...SUMMARY, reps: 10 })).toBe(true);
    expect(isCameraPoseVerified({ ...SUMMARY, reps: 12 })).toBe(true);
  });

  it("rejects counts outside tolerance", () => {
    expect(isCameraPoseVerified({ ...SUMMARY, reps: 7 })).toBe(false);
    expect(isCameraPoseVerified({ ...SUMMARY, reps: 13 })).toBe(false);
  });

  it("builds a backend verified-workout payload without camera media", () => {
    expect(buildCameraWorkoutPayload(SUMMARY)).toEqual({
      exercise: "pushup",
      reps: 10,
      verification: "camera_pose",
      duration_seconds: 30,
      client_workout_id: "web_camera_pushup_1700000030000",
    });
  });
});
