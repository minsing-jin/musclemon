export type CameraPoseExercise = "pushup" | "plank" | "squat" | "burpee";

export interface PoseRepSummary {
  exercise: CameraPoseExercise;
  reps: number;
  startedAtMs: number;
  completedAtMs: number;
  detector: "movenet" | "mediapipe" | "stub";
}

export interface VerifiedCameraWorkoutPayload {
  exercise: CameraPoseExercise;
  reps: number;
  verification: "camera_pose";
  duration_seconds: number;
  client_workout_id: string;
}

export function isCameraPoseVerified(
  summary: PoseRepSummary,
  targetReps = 10,
  tolerance = 2,
): boolean {
  if (summary.reps < 1) return false;
  return Math.abs(summary.reps - targetReps) <= tolerance;
}

export function buildCameraWorkoutPayload(
  summary: PoseRepSummary,
): VerifiedCameraWorkoutPayload | null {
  if (!isCameraPoseVerified(summary)) return null;
  const completedAt = Math.max(summary.startedAtMs, summary.completedAtMs);
  return {
    exercise: summary.exercise,
    reps: summary.reps,
    verification: "camera_pose",
    duration_seconds: Math.max(1, Math.ceil((completedAt - summary.startedAtMs) / 1000)),
    client_workout_id: `web_camera_${summary.exercise}_${Math.floor(completedAt)}`.slice(0, 64),
  };
}
