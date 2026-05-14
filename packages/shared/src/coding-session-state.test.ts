/**
 * Tests for the CodingSessionState schema.
 *
 * Covers:
 *   - Schema version constant and type
 *   - Valid state acceptance (full and minimal)
 *   - Field-level validation errors
 *   - Nullable field handling
 *   - buildInitialCodingSessionState helper
 */

import { describe, it, expect } from "vitest";

import {
  CODING_SESSION_STATE_SCHEMA_VERSION,
  validateCodingSessionState,
  buildInitialCodingSessionState,
  CODING_SESSION_STATE_STATUSES,
  TRIGGER_TYPES,
  type CodingSessionState,
} from "./coding-session-state";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const VALID_UUID = "a1b2c3d4-e5f6-4789-8abc-def012345678";
const VALID_TS = "2026-05-07T12:00:00.000Z";
const VALID_TS_2 = "2026-05-07T12:30:00.000Z";

function validState(overrides?: Partial<CodingSessionState>): CodingSessionState {
  return {
    schemaVersion: CODING_SESSION_STATE_SCHEMA_VERSION,
    sessionId: VALID_UUID,
    status: "active",
    cumulativeActiveMs: 0,
    turnCount: 0,
    snoozedUntil: null,
    promptsDisabledForSession: false,
    lastActivityAt: VALID_TS,
    triggerEvaluationResult: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Schema version
// ---------------------------------------------------------------------------

describe("CODING_SESSION_STATE_SCHEMA_VERSION", () => {
  it("is the string '1.0'", () => {
    expect(CODING_SESSION_STATE_SCHEMA_VERSION).toBe("1.0");
  });
});

// ---------------------------------------------------------------------------
// validateCodingSessionState — happy paths
// ---------------------------------------------------------------------------

describe("validateCodingSessionState — valid inputs", () => {
  it("accepts a minimal valid state (no snooze, no evaluation)", () => {
    const result = validateCodingSessionState(validState());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.sessionId).toBe(VALID_UUID);
      expect(result.value.status).toBe("active");
      expect(result.value.snoozedUntil).toBeNull();
      expect(result.value.triggerEvaluationResult).toBeNull();
    }
  });

  it("accepts all four session statuses", () => {
    for (const status of CODING_SESSION_STATE_STATUSES) {
      const result = validateCodingSessionState(validState({ status }));
      expect(result.ok).toBe(true);
    }
  });

  it("accepts a state with a snooze timestamp", () => {
    const result = validateCodingSessionState(
      validState({ snoozedUntil: VALID_TS_2 }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.snoozedUntil).toBe(VALID_TS_2);
    }
  });

  it("accepts a state with prompts disabled for the session", () => {
    const result = validateCodingSessionState(
      validState({ promptsDisabledForSession: true }),
    );
    expect(result.ok).toBe(true);
  });

  it("accepts a state with a full trigger evaluation result", () => {
    const state = validState({
      triggerEvaluationResult: {
        evaluatedAt: VALID_TS,
        triggeredBy: "no_action",
        snoozed: false,
        disabledForSession: false,
      },
    });
    const result = validateCodingSessionState(state);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.triggerEvaluationResult?.triggeredBy).toBe("no_action");
    }
  });

  it("accepts all trigger types in the evaluation result", () => {
    for (const triggeredBy of TRIGGER_TYPES) {
      const result = validateCodingSessionState(
        validState({
          triggerEvaluationResult: {
            evaluatedAt: VALID_TS,
            triggeredBy,
            snoozed: false,
            disabledForSession: false,
          },
        }),
      );
      expect(result.ok).toBe(true);
    }
  });

  it("accepts triggeredBy: null in the evaluation result", () => {
    const result = validateCodingSessionState(
      validState({
        triggerEvaluationResult: {
          evaluatedAt: VALID_TS,
          triggeredBy: null,
          snoozed: false,
          disabledForSession: false,
        },
      }),
    );
    expect(result.ok).toBe(true);
  });

  it("accepts large cumulativeActiveMs and turnCount", () => {
    const result = validateCodingSessionState(
      validState({ cumulativeActiveMs: 3_600_000, turnCount: 9999 }),
    );
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// validateCodingSessionState — rejection paths
// ---------------------------------------------------------------------------

describe("validateCodingSessionState — invalid inputs", () => {
  it("rejects a non-object", () => {
    for (const bad of [null, 42, "string", true, []]) {
      const result = validateCodingSessionState(bad);
      expect(result.ok).toBe(false);
    }
  });

  it("rejects an incorrect schemaVersion", () => {
    const result = validateCodingSessionState(
      validState({ schemaVersion: "0.9" as "1.0" }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === "schemaVersion")).toBe(true);
    }
  });

  it("rejects a non-uuid sessionId", () => {
    const result = validateCodingSessionState(
      validState({ sessionId: "not-a-uuid" }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === "sessionId")).toBe(true);
    }
  });

  it("rejects an unknown status", () => {
    const result = validateCodingSessionState(
      validState({ status: "unknown" as CodingSessionState["status"] }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === "status")).toBe(true);
    }
  });

  it("rejects negative cumulativeActiveMs", () => {
    const result = validateCodingSessionState(
      validState({ cumulativeActiveMs: -1 }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(
        result.issues.some((i) => i.path === "cumulativeActiveMs"),
      ).toBe(true);
    }
  });

  it("rejects a float cumulativeActiveMs", () => {
    const result = validateCodingSessionState(
      validState({ cumulativeActiveMs: 1.5 }),
    );
    expect(result.ok).toBe(false);
  });

  it("rejects negative turnCount", () => {
    const result = validateCodingSessionState(validState({ turnCount: -1 }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === "turnCount")).toBe(true);
    }
  });

  it("rejects an invalid snoozedUntil timestamp", () => {
    const result = validateCodingSessionState(
      validState({ snoozedUntil: "not-a-date" }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === "snoozedUntil")).toBe(true);
    }
  });

  it("rejects a non-boolean promptsDisabledForSession", () => {
    const result = validateCodingSessionState(
      validState({ promptsDisabledForSession: "yes" as unknown as boolean }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(
        result.issues.some((i) => i.path === "promptsDisabledForSession"),
      ).toBe(true);
    }
  });

  it("rejects an invalid lastActivityAt timestamp", () => {
    const result = validateCodingSessionState(
      validState({ lastActivityAt: "2026-05-07 12:00:00" }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === "lastActivityAt")).toBe(true);
    }
  });

  it("rejects a timestamp without Z suffix", () => {
    const result = validateCodingSessionState(
      validState({ lastActivityAt: "2026-05-07T12:00:00+00:00" }),
    );
    expect(result.ok).toBe(false);
  });

  it("rejects an unknown triggeredBy in evaluation result", () => {
    const result = validateCodingSessionState(
      validState({
        triggerEvaluationResult: {
          evaluatedAt: VALID_TS,
          triggeredBy: "unknown_trigger" as "no_action",
          snoozed: false,
          disabledForSession: false,
        },
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(
        result.issues.some((i) =>
          i.path.includes("triggerEvaluationResult"),
        ),
      ).toBe(true);
    }
  });

  it("collects multiple issues in one call", () => {
    const result = validateCodingSessionState({
      schemaVersion: "99.0",
      sessionId: "bad",
      status: "flying",
      cumulativeActiveMs: -5,
      turnCount: -1,
      snoozedUntil: "bad-date",
      promptsDisabledForSession: "nope",
      lastActivityAt: "bad-date",
      triggerEvaluationResult: null,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.length).toBeGreaterThan(3);
    }
  });
});

// ---------------------------------------------------------------------------
// buildInitialCodingSessionState
// ---------------------------------------------------------------------------

describe("buildInitialCodingSessionState", () => {
  it("returns a valid initial state for a well-formed session", () => {
    const state = buildInitialCodingSessionState({
      sessionId: VALID_UUID,
      startedAt: VALID_TS,
    });
    expect(state.schemaVersion).toBe(CODING_SESSION_STATE_SCHEMA_VERSION);
    expect(state.sessionId).toBe(VALID_UUID);
    expect(state.status).toBe("active");
    expect(state.cumulativeActiveMs).toBe(0);
    expect(state.turnCount).toBe(0);
    expect(state.snoozedUntil).toBeNull();
    expect(state.promptsDisabledForSession).toBe(false);
    expect(state.lastActivityAt).toBe(VALID_TS);
    expect(state.triggerEvaluationResult).toBeNull();
  });

  it("throws when sessionId is not a valid uuid", () => {
    expect(() =>
      buildInitialCodingSessionState({
        sessionId: "not-a-uuid",
        startedAt: VALID_TS,
      }),
    ).toThrow();
  });

  it("throws when startedAt is not a valid ISO UTC timestamp", () => {
    expect(() =>
      buildInitialCodingSessionState({
        sessionId: VALID_UUID,
        startedAt: "2026-05-07 12:00:00",
      }),
    ).toThrow();
  });
});
