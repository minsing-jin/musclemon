import {
  buildCameraWorkoutPayload,
  isCameraPoseVerified,
  type PoseRepSummary,
} from "../camera-pose-verification";

export interface CameraPoseCardOptions {
  latestSummary?: PoseRepSummary | null;
  onStart?: () => void;
}

export function renderCameraPoseCard(
  options: CameraPoseCardOptions = {},
): HTMLElement {
  const root = document.createElement("section");
  root.className = "camera-pose-card";
  root.setAttribute("aria-label", "Camera pose verification");

  const title = document.createElement("h2");
  title.className = "camera-pose-card__title";
  title.textContent = "Camera pose verification";

  const body = document.createElement("p");
  body.className = "camera-pose-card__body";
  body.textContent =
    "Count 10 pushups with on-device pose estimation. Frames stay in your browser and only rep totals are submitted.";

  const status = document.createElement("p");
  status.className = "camera-pose-card__status";
  status.dataset.testid = "camera-pose-status";
  const summary = options.latestSummary ?? null;
  const payload = summary ? buildCameraWorkoutPayload(summary) : null;
  if (!summary) {
    status.textContent = "No camera workout verified yet.";
  } else if (isCameraPoseVerified(summary)) {
    status.textContent = `Verified ${summary.reps} ${summary.exercise} reps with ${summary.detector}.`;
    status.dataset.clientWorkoutId = payload?.client_workout_id ?? "";
  } else {
    status.textContent = `${summary.reps} reps detected; target is 10 ±2 reps.`;
  }

  const button = document.createElement("button");
  button.type = "button";
  button.className = "camera-pose-card__start";
  button.dataset.testid = "camera-pose-start";
  button.textContent = "Start camera check";
  button.addEventListener("click", () => options.onStart?.());

  root.append(title, body, status, button);
  return root;
}
