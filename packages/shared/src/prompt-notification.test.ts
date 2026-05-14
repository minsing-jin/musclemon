/**
 * Tests for the exercise-prompt notification builder. Same conventions as
 * `idle-trigger.test.ts` / `snooze.test.ts` / `session.test.ts`:
 * vitest-flavored `describe`/`it`/`expect`, no ambient time.
 */

import { describe, it, expect } from "vitest";

import {
  DEFAULT_SUGGESTION_BY_EXERCISE,
  EXERCISE_STAT_MAP,
  NOOP_DISPATCHER,
  PROMPT_EXERCISE_TYPES,
  TRIGGER_REASONS,
  buildExerciseNotification,
  formatSuggestion,
  selectExerciseByRotation,
} from "./prompt-notification";

const T0 = Date.parse("2026-05-06T12:00:00Z"); // fixed epoch ms (60_000-aligned)
const NOTIF_ID = "11111111-2222-4333-8444-555555555555";

describe("constants & maps", () => {
  it("enumerates the Seed-mandated trigger reasons", () => {
    expect(TRIGGER_REASONS).toEqual([
      "no_action_idle",
      "cumulative_session",
      "turn_count",
      "manual",
    ]);
  });

  it("enumerates the Tier-1 exercise vocabulary in the canonical order", () => {
    expect(PROMPT_EXERCISE_TYPES).toEqual(["pushup", "plank", "squat", "burpee"]);
  });

  it("maps each exercise to the Seed-mandated stat", () => {
    expect(EXERCISE_STAT_MAP).toEqual({
      pushup: "ATK",
      plank: "DEF",
      squat: "HP",
      burpee: "SPD",
    });
  });

  it("ships a default suggestion for every exercise", () => {
    for (const ex of PROMPT_EXERCISE_TYPES) {
      const s = DEFAULT_SUGGESTION_BY_EXERCISE[ex];
      expect(s.exerciseType).toBe(ex);
      if (ex === "plank") {
        expect(s.targetReps).toBe(0);
        expect(s.targetDurationMs).toBeGreaterThan(0);
      } else {
        expect(s.targetReps).toBeGreaterThan(0);
        expect(s.targetDurationMs).toBe(0);
      }
    }
  });

  it("uses the Seed default of 10 pushups for the demo loop", () => {
    expect(DEFAULT_SUGGESTION_BY_EXERCISE.pushup.targetReps).toBe(10);
  });
});

describe("selectExerciseByRotation", () => {
  it("rotates through the four exercises in canonical order", () => {
    expect(selectExerciseByRotation(0)).toBe("pushup");
    expect(selectExerciseByRotation(1)).toBe("plank");
    expect(selectExerciseByRotation(2)).toBe("squat");
    expect(selectExerciseByRotation(3)).toBe("burpee");
    expect(selectExerciseByRotation(4)).toBe("pushup");
  });

  it("clamps non-finite / negative seeds to a valid index", () => {
    expect(selectExerciseByRotation(Number.NaN)).toBe("pushup");
    expect(selectExerciseByRotation(-Infinity)).toBe("pushup");
    // -3 → abs → 3 → "burpee"
    expect(selectExerciseByRotation(-3)).toBe("burpee");
  });
});

describe("formatSuggestion", () => {
  it("formats rep-based exercises with plural rules", () => {
    expect(
      formatSuggestion({ exerciseType: "pushup", targetReps: 10, targetDurationMs: 0 }),
    ).toBe("10 pushups");
    expect(
      formatSuggestion({ exerciseType: "squat", targetReps: 1, targetDurationMs: 0 }),
    ).toBe("1 squat");
    expect(
      formatSuggestion({ exerciseType: "burpee", targetReps: 5, targetDurationMs: 0 }),
    ).toBe("5 burpees");
  });

  it("formats plank as a duration in seconds", () => {
    expect(
      formatSuggestion({ exerciseType: "plank", targetReps: 0, targetDurationMs: 30_000 }),
    ).toBe("30s plank");
  });
});

describe("buildExerciseNotification — defaults", () => {
  it("produces a payload with all required fields populated", () => {
    const notif = buildExerciseNotification({
      notificationId: NOTIF_ID,
      trigger: "no_action_idle",
      now: T0,
    });
    expect(notif.id).toBe(NOTIF_ID);
    expect(notif.trigger).toBe("no_action_idle");
    expect(notif.scheduledAt).toBe("2026-05-06T12:00:00.000Z");
    expect(notif.title).toBe("Time to move");
    expect(notif.actionLabel).toBe("Start workout");
    expect(notif.suggestion.exerciseType).toBeDefined();
    // Body must inline the suggestion *and* the stat for clarity.
    expect(notif.body).toMatch(/(pushup|plank|squat|burpee)/);
    expect(notif.body).toMatch(/\+(ATK|DEF|HP|SPD)/);
  });

  it("rotates suggestion deterministically by minute", () => {
    // Seed = floor(now / 60_000); two calls one minute apart rotate by one.
    const a = buildExerciseNotification({
      notificationId: NOTIF_ID,
      trigger: "no_action_idle",
      now: T0,
    });
    const b = buildExerciseNotification({
      notificationId: NOTIF_ID,
      trigger: "no_action_idle",
      now: T0 + 60_000,
    });
    const idxA = PROMPT_EXERCISE_TYPES.indexOf(a.suggestion.exerciseType);
    const idxB = PROMPT_EXERCISE_TYPES.indexOf(b.suggestion.exerciseType);
    expect((idxA + 1) % PROMPT_EXERCISE_TYPES.length).toBe(idxB);
  });

  it("uses the same suggestion for two calls inside the same minute", () => {
    const a = buildExerciseNotification({
      notificationId: NOTIF_ID,
      trigger: "no_action_idle",
      now: T0,
    });
    const b = buildExerciseNotification({
      notificationId: NOTIF_ID,
      trigger: "no_action_idle",
      now: T0 + 5_000,
    });
    expect(a.suggestion.exerciseType).toBe(b.suggestion.exerciseType);
  });

  it("varies title text per trigger reason", () => {
    const titles = TRIGGER_REASONS.map(
      (t) =>
        buildExerciseNotification({
          notificationId: NOTIF_ID,
          trigger: t,
          now: T0,
          rotationSeed: 0,
        }).title,
    );
    // No duplicates — every trigger reason should produce a distinct
    // top-line copy so the user knows why they were prompted.
    expect(new Set(titles).size).toBe(titles.length);
  });
});

describe("buildExerciseNotification — overrides", () => {
  it("honors forceExercise (manual slash command path)", () => {
    const notif = buildExerciseNotification({
      notificationId: NOTIF_ID,
      trigger: "manual",
      now: T0,
      rotationSeed: 0, // would otherwise be pushup
      forceExercise: "burpee",
    });
    expect(notif.suggestion.exerciseType).toBe("burpee");
    expect(notif.suggestion.targetReps).toBe(
      DEFAULT_SUGGESTION_BY_EXERCISE.burpee.targetReps,
    );
  });

  it("honors forceTargetReps for rep-based exercises", () => {
    const notif = buildExerciseNotification({
      notificationId: NOTIF_ID,
      trigger: "manual",
      now: T0,
      forceExercise: "pushup",
      forceTargetReps: 25,
    });
    expect(notif.suggestion.targetReps).toBe(25);
    expect(notif.suggestion.targetDurationMs).toBe(0);
    expect(notif.body).toContain("25 pushups");
  });

  it("ignores forceTargetReps on plank and uses forceDurationMs instead", () => {
    const notif = buildExerciseNotification({
      notificationId: NOTIF_ID,
      trigger: "manual",
      now: T0,
      forceExercise: "plank",
      forceTargetReps: 25, // ignored
      forceDurationMs: 60_000,
    });
    expect(notif.suggestion.exerciseType).toBe("plank");
    expect(notif.suggestion.targetReps).toBe(0);
    expect(notif.suggestion.targetDurationMs).toBe(60_000);
    expect(notif.body).toContain("60s plank");
  });

  it("falls back to the default rep count when forceTargetReps is not positive", () => {
    const notif = buildExerciseNotification({
      notificationId: NOTIF_ID,
      trigger: "manual",
      now: T0,
      forceExercise: "squat",
      forceTargetReps: 0, // not positive — should be ignored
    });
    expect(notif.suggestion.targetReps).toBe(
      DEFAULT_SUGGESTION_BY_EXERCISE.squat.targetReps,
    );
  });
});

describe("buildExerciseNotification — determinism", () => {
  it("two builds with the same inputs produce identical payloads", () => {
    const a = buildExerciseNotification({
      notificationId: NOTIF_ID,
      trigger: "cumulative_session",
      now: T0 + 123_456,
    });
    const b = buildExerciseNotification({
      notificationId: NOTIF_ID,
      trigger: "cumulative_session",
      now: T0 + 123_456,
    });
    expect(a).toEqual(b);
  });

  it("scheduledAt is canonical ISO 8601 UTC ending in Z", () => {
    const notif = buildExerciseNotification({
      notificationId: NOTIF_ID,
      trigger: "no_action_idle",
      now: T0,
    });
    expect(notif.scheduledAt.endsWith("Z")).toBe(true);
    expect(Number.isFinite(Date.parse(notif.scheduledAt))).toBe(true);
  });
});

describe("NOOP_DISPATCHER", () => {
  it("returns false so callers can detect missing wiring", async () => {
    const notif = buildExerciseNotification({
      notificationId: NOTIF_ID,
      trigger: "no_action_idle",
      now: T0,
    });
    expect(await NOOP_DISPATCHER.send(notif)).toBe(false);
  });
});
