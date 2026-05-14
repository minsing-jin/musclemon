/**
 * Tests for the workout-timer card's submission feedback helpers
 * (Sub-AC 4 of AC 30204).
 *
 * Why only the pure helpers and not the DOM wiring:
 *   The web app's vitest setup runs in the default node environment with
 *   no jsdom / happy-dom (see `apps/web/vite.config.ts` and the existing
 *   `router.test.ts` note). The card's DOM construction is exercised
 *   through `tsc` and the page-level integration code; here we pin the
 *   exact copy and visual variants the user will see for each lifecycle
 *   state, plus the screen-reader announcement strings.
 *
 * Coverage, in order:
 *   * `submissionFeedbackText` — `idle` returns null (panel hidden);
 *     `submitting` shows progress copy with the exercise name; `success`
 *     shows the awarded XP and the new pet level / XP-in-level snapshot;
 *     `error` exposes the error message and asks the panel to render
 *     a Retry button.
 *   * `submissionLiveAnnouncement` — terse strings the off-screen live
 *     region announces, so screen reader users hear "Earned 30 XP"
 *     without the longer detail line repeating in their ears.
 *   * Variant mapping — `info` for in-flight, `success` for the happy
 *     path, `error` for failures. The CSS keys off the `data-variant`
 *     attribute, so the variant string is part of the contract.
 */
import { describe, it, expect } from "vitest";

import {
  submissionFeedbackText,
  submissionLiveAnnouncement,
  type WorkoutSubmissionState,
} from "./workout-timer-card";
import type {
  SubmitWorkoutSessionResult,
  VerifiedTimerSession,
  WirePetStatus,
} from "../workout-submission";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const T0 = 1_700_000_000_000;

function freshSession(
  overrides: Partial<VerifiedTimerSession> = {},
): VerifiedTimerSession {
  return {
    exerciseType: "pushup",
    durationMs: 30_000,
    completedAt: T0,
    ...overrides,
  };
}

function freshPet(overrides: Partial<WirePetStatus> = {}): WirePetStatus {
  return {
    pet_id: "pet_user-1",
    name: "Sprout",
    species: "sproutling",
    xp: 30,
    level: 1,
    evolution_stage: "hatchling",
    xp_in_current_level: 30,
    xp_to_next_level: 100,
    created_at: "2026-05-06T10:00:00Z",
    updated_at: "2026-05-06T10:05:00Z",
    ...overrides,
  };
}

function freshResult(
  overrides: Partial<SubmitWorkoutSessionResult> = {},
): SubmitWorkoutSessionResult {
  return {
    xpAwarded: 30,
    session: freshSession(),
    pet: freshPet(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// submissionFeedbackText
// ---------------------------------------------------------------------------

describe("submissionFeedbackText", () => {
  it("returns null for the idle state so the panel can be hidden", () => {
    expect(submissionFeedbackText({ status: "idle" })).toBeNull();
  });

  it("shows in-flight copy with the exercise name while submitting", () => {
    const state: WorkoutSubmissionState = {
      status: "submitting",
      session: freshSession({ exerciseType: "squat" }),
    };
    const text = submissionFeedbackText(state);
    expect(text).not.toBeNull();
    expect(text!.title).toMatch(/submitting/i);
    expect(text!.detail).toContain("Squats");
    expect(text!.showRetry).toBe(false);
    expect(text!.variant).toBe("info");
  });

  it("celebrates the XP grant on success and surfaces pet level + XP-in-level", () => {
    const state: WorkoutSubmissionState = {
      status: "success",
      result: freshResult({
        xpAwarded: 42,
        pet: freshPet({
          name: "Sprout",
          level: 4,
          xp_in_current_level: 12,
          xp_to_next_level: 80,
        }),
      }),
    };
    const text = submissionFeedbackText(state);
    expect(text).not.toBeNull();
    expect(text!.title).toBe("+42 XP earned!");
    // Detail names the pet, the exercise, the new level and the
    // XP-in-level so the dashboard surfaces match without an extra fetch.
    expect(text!.detail).toContain("Sprout");
    expect(text!.detail).toContain("Pushups");
    expect(text!.detail).toContain("Lv 4");
    expect(text!.detail).toContain("12/80 XP");
    expect(text!.showRetry).toBe(false);
    expect(text!.variant).toBe("success");
  });

  it("includes the underlying error message and asks for a Retry button on failure", () => {
    const state: WorkoutSubmissionState = {
      status: "error",
      message: "POST /v1/pets/me/grant-xp failed: HTTP 503 — backend down",
      session: freshSession(),
    };
    const text = submissionFeedbackText(state);
    expect(text).not.toBeNull();
    expect(text!.title).toMatch(/couldn't submit/i);
    expect(text!.detail).toContain("HTTP 503");
    expect(text!.detail).toContain("backend down");
    expect(text!.showRetry).toBe(true);
    expect(text!.variant).toBe("error");
  });
});

// ---------------------------------------------------------------------------
// submissionLiveAnnouncement
// ---------------------------------------------------------------------------

describe("submissionLiveAnnouncement", () => {
  it("emits an empty string when idle (so the live region stays silent)", () => {
    expect(submissionLiveAnnouncement({ status: "idle" })).toBe("");
  });

  it("announces the in-flight transition once, terse", () => {
    expect(
      submissionLiveAnnouncement({
        status: "submitting",
        session: freshSession(),
      }),
    ).toBe("Submitting workout for XP.");
  });

  it("announces the awarded XP on success", () => {
    expect(
      submissionLiveAnnouncement({
        status: "success",
        result: freshResult({ xpAwarded: 75 }),
      }),
    ).toBe("Earned 75 XP.");
  });

  it("announces the failure with the error message on error", () => {
    expect(
      submissionLiveAnnouncement({
        status: "error",
        message: "Network unreachable",
        session: freshSession(),
      }),
    ).toBe("Workout submission failed: Network unreachable.");
  });
});
