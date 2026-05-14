/** @vitest-environment happy-dom */
import { describe, expect, it, vi } from "vitest";

import { renderCameraPoseCard } from "./camera-pose-card";

describe("renderCameraPoseCard", () => {
  it("renders privacy copy and start action", () => {
    const onStart = vi.fn();
    const root = renderCameraPoseCard({ onStart });
    expect(root.textContent).toContain("Frames stay in your browser");
    root.querySelector<HTMLButtonElement>('[data-testid="camera-pose-start"]')?.click();
    expect(onStart).toHaveBeenCalledOnce();
  });

  it("renders verified status and client workout id for a valid summary", () => {
    const root = renderCameraPoseCard({
      latestSummary: {
        exercise: "pushup",
        reps: 10,
        detector: "movenet",
        startedAtMs: 1_700_000_000_000,
        completedAtMs: 1_700_000_030_000,
      },
    });
    const status = root.querySelector<HTMLElement>('[data-testid="camera-pose-status"]');
    expect(status?.textContent).toContain("Verified 10 pushup reps");
    expect(status?.dataset.clientWorkoutId).toBe("web_camera_pushup_1700000030000");
  });
});
